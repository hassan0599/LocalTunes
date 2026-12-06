import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { CoverImage } from '@/components/CoverImage';
import { SegmentedControl } from '@/components/SegmentedControl';
import { StackScreen } from '@/components/StackScreen';
import { radius, TOUCH, useTheme } from '@/components/theme';
import { showTrackActions } from '@/components/trackActions';
import {
  clearHistory,
  formatListened,
  getStats,
  listHistory,
  STATS_PERIODS,
  timeAgo,
  type HistoryEntry,
  type Stats,
  type StatsPeriod,
} from '@/db/stats';
import { playTracks } from '@/services/playback/PlaybackService';
import { useLibraryVersion, usePlaysVersion } from '@/state/library';

const HISTORY_SHOWN = 50;

/** Listening stats: totals and top songs / artists / albums per period, plus recent plays. */
export default function StatsScreen() {
  const t = useTheme();
  const db = useSQLiteContext();
  const [period, setPeriod] = useState<StatsPeriod>('month');
  const [stats, setStats] = useState<Stats | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  /** When the data was read, for "5 min ago" labels. */
  const [loadedAt, setLoadedAt] = useState(0);
  const plays = usePlaysVersion((s) => s.version);
  const library = useLibraryVersion((s) => s.version);
  const [cleared, setCleared] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([getStats(db, period), listHistory(db, HISTORY_SHOWN)]).then(
      ([s, h]) => {
        if (!alive) return;
        setStats(s);
        setHistory(h);
        setLoadedAt(Date.now());
      },
      (e) => console.warn('stats: load failed', e),
    );
    return () => {
      alive = false;
    };
  }, [db, period, plays, library, cleared]);

  const confirmClear = () =>
    Alert.alert('Clear listening history?', 'The list of past plays and the 7-day, 30-day and yearly stats start over. Play counts on songs (and "All time") are kept.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear',
        style: 'destructive',
        onPress: async () => {
          await clearHistory(db);
          setCleared((n) => n + 1);
        },
      },
    ]);

  const s = stats?.summary;
  const empty = !!stats && s?.plays === 0;

  return (
    <StackScreen title="Listening stats">
      <ScrollView contentContainerStyle={styles.content}>
        <SegmentedControl options={STATS_PERIODS} value={period} onChange={setPeriod} />

        {!stats ? (
          <ActivityIndicator color={t.accent} style={{ marginTop: 48 }} />
        ) : empty ? (
          <Text style={[styles.empty, { color: t.textMuted }]}>
            {period === 'all' ? 'Play some music and your stats will show up here.' : 'No plays in this period yet.'}
          </Text>
        ) : (
          <>
            <View style={styles.tiles}>
              <Tile label="Plays" value={String(s!.plays)} />
              <Tile label="Listening time" value={formatListened(s!.listenedMs)} />
              <Tile label="Songs" value={String(s!.songs)} />
              <Tile label="Artists" value={String(s!.artists)} />
            </View>
            {period === 'all' && (
              <Text style={[styles.note, { color: t.textFaint }]}>All time counts every play, including ones from before Local Tunes kept a history.</Text>
            )}

            <Section title="Top songs">
              {stats.topTracks.map((tr, i) => (
                <Row
                  key={tr.id}
                  rank={i + 1}
                  art={<CoverImage uri={tr.artwork_uri} seed={tr.album ?? tr.title} size={44} />}
                  title={tr.title}
                  subtitle={tr.artist ?? 'Unknown artist'}
                  plays={tr.plays}
                  onPress={() => playTracks(stats.topTracks, i)}
                  onLongPress={() => showTrackActions(db, tr)}
                />
              ))}
            </Section>

            {stats.topArtists.length > 0 && (
              <Section title="Top artists">
                {stats.topArtists.map((a, i) => (
                  <Row
                    key={a.artist}
                    rank={i + 1}
                    art={<CoverImage uri={null} seed={a.artist} size={44} round />}
                    title={a.artist}
                    subtitle={`${a.songs} ${a.songs === 1 ? 'song' : 'songs'}`}
                    plays={a.plays}
                    onPress={() => router.push({ pathname: '/artist', params: { name: a.artist } })}
                  />
                ))}
              </Section>
            )}

            {stats.topAlbums.length > 0 && (
              <Section title="Top albums">
                {stats.topAlbums.map((a, i) => (
                  <Row
                    key={`${a.album}\u0000${a.artist ?? ''}`}
                    rank={i + 1}
                    art={<CoverImage uri={a.artwork_uri} seed={a.album} size={44} />}
                    title={a.album}
                    subtitle={a.artist ?? 'Unknown artist'}
                    plays={a.plays}
                    onPress={() => router.push({ pathname: '/album', params: { name: a.album, artist: a.artist ?? '' } })}
                  />
                ))}
              </Section>
            )}
          </>
        )}

        {history.length > 0 && (
          <Section title="Recently played">
            {history.map((h) => (
              <Row
                key={h.play_id}
                art={<CoverImage uri={h.artwork_uri} seed={h.album ?? h.title} size={44} />}
                title={h.title}
                subtitle={`${h.artist ?? 'Unknown artist'} · ${timeAgo(h.played_at, loadedAt)}`}
                onPress={() => playTracks([h], 0)}
                onLongPress={() => showTrackActions(db, h)}
              />
            ))}
            <Pressable onPress={confirmClear} style={styles.clear} accessibilityRole="button">
              <Text style={{ color: t.danger, fontWeight: '600' }}>Clear listening history</Text>
            </Pressable>
          </Section>
        )}
      </ScrollView>
    </StackScreen>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: t.surface }]} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[styles.tileValue, { color: t.text }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text style={{ color: t.textMuted, fontSize: 13 }}>{label}</Text>
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <Text style={[styles.sectionTitle, { color: t.text }]} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

function Row({
  rank,
  art,
  title,
  subtitle,
  plays,
  onPress,
  onLongPress,
}: {
  rank?: number;
  art: ReactNode;
  title: string;
  subtitle: string;
  plays?: number;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const t = useTheme();
  const playsText = plays != null ? `${plays} ${plays === 1 ? 'play' : 'plays'}` : '';
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
      accessibilityRole="button"
      accessibilityLabel={[rank ? `Number ${rank}` : null, title, subtitle, playsText].filter(Boolean).join(', ')}
    >
      {rank != null && <Text style={[styles.rank, { color: t.textMuted }]}>{rank}</Text>}
      {art}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>
          {title}
        </Text>
        <Text numberOfLines={1} style={{ color: t.textMuted, fontSize: 13 }}>
          {subtitle}
        </Text>
      </View>
      {!!playsText && <Text style={[styles.plays, { color: t.textMuted }]}>{playsText}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingVertical: 12, gap: 20, paddingBottom: 32 },
  empty: { textAlign: 'center', marginTop: 48, paddingHorizontal: 32 },
  note: { fontSize: 12, paddingHorizontal: 16, marginTop: -12 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 },
  tile: { flexBasis: '48%', flexGrow: 1, borderRadius: radius.lg, padding: 14, gap: 2 },
  tileValue: { fontSize: 22, fontWeight: '700' },
  sectionTitle: { fontSize: 18, fontWeight: '700', paddingHorizontal: 16, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 60 },
  rank: { width: 22, textAlign: 'center', fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  plays: { fontSize: 13, fontVariant: ['tabular-nums'] },
  clear: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: 16, marginTop: 8 },
});
