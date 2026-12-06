import Ionicons from '@expo/vector-icons/Ionicons';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { StackScreen } from '@/components/StackScreen';
import { radius, TOUCH, useTheme } from '@/components/theme';
import { cancelCoverJob, countMissingCovers, startCoverJob, useCoverJob } from '@/services/library/coverFetch';
import { useLibraryVersion } from '@/state/library';
import { useNetwork } from '@/state/network';

/** Find cover art for songs that have none (copied from the same album, or looked up online). */
export default function CoverArtScreen() {
  const t = useTheme();
  const db = useSQLiteContext();
  const job = useCoverJob();
  const version = useLibraryVersion((s) => s.version);
  const online = useNetwork((s) => s.online);
  const [missing, setMissing] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    countMissingCovers(db).then(
      (n) => alive && setMissing(n),
      (e) => console.warn('cover art: count failed', e),
    );
    return () => {
      alive = false;
    };
  }, [db, version, job.status]);

  const running = job.status === 'running';
  const progress = job.total ? job.done / job.total : 0;

  return (
    <StackScreen title="Missing cover art">
      <ScrollView contentContainerStyle={styles.content}>
        {!online && (
          <View style={[styles.offline, { backgroundColor: t.surface }]} accessibilityLiveRegion="polite">
            <Ionicons name="cloud-offline-outline" size={16} color={t.textMuted} />
            <Text style={{ color: t.textMuted, flex: 1 }}>Offline: only covers from other songs on the same album can be used.</Text>
          </View>
        )}
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Ionicons name="image-outline" size={36} color={t.textMuted} />
          <Text style={[styles.big, { color: t.text }]}>
            {missing == null ? '…' : missing === 0 ? 'Every song has cover art' : `${missing} ${missing === 1 ? 'song has' : 'songs have'} no cover art`}
          </Text>
          <Text style={{ color: t.textMuted, textAlign: 'center' }}>
            Songs on an album where another song has a cover get that cover. For the rest, Local Tunes looks the album (or song) up on
            MusicBrainz and downloads its cover from the Cover Art Archive. Only matches with the same title and artist are used.
          </Text>
        </View>

        {running ? (
          <View style={styles.progressBox} accessibilityLiveRegion="polite">
            <Text style={{ color: t.text, fontWeight: '600' }}>
              {job.total ? `Checking ${Math.min(job.done + 1, job.total)} of ${job.total}…` : 'Getting ready…'}
            </Text>
            <View style={[styles.track, { backgroundColor: t.elevated }]}>
              <View style={[styles.fill, { width: `${Math.round(progress * 100)}%`, backgroundColor: t.accent }]} />
            </View>
            <Text style={{ color: t.textMuted }}>
              {job.covered} {job.covered === 1 ? 'song' : 'songs'} got a cover so far. You can leave this screen; it keeps going.
            </Text>
            <Pressable onPress={cancelCoverJob} style={({ pressed }) => [styles.button, { backgroundColor: pressed ? t.elevated : t.surface }]} accessibilityRole="button">
              <Text style={{ color: t.text, fontWeight: '700' }}>Stop</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {(job.status === 'done' || job.status === 'cancelled') && (
              <View style={[styles.result, { backgroundColor: t.surface }]} accessibilityLiveRegion="polite">
                <Text style={{ color: t.text, fontWeight: '700' }}>{job.status === 'cancelled' ? 'Stopped' : 'Done'}</Text>
                <Text style={{ color: t.textMuted }}>
                  {job.covered} {job.covered === 1 ? 'song' : 'songs'} got cover art
                  {job.notFound ? `; no cover found for ${job.notFound} ${job.notFound === 1 ? 'album or song' : 'albums or songs'}` : ''}.
                </Text>
                {job.offline && <Text style={{ color: t.textMuted }}>You were offline, so nothing was looked up online. Try again when you’re connected.</Text>}
              </View>
            )}
            <Pressable
              onPress={() => startCoverJob(db)}
              disabled={!missing}
              style={({ pressed }) => [styles.button, { backgroundColor: pressed ? t.accentPressed : t.accent, opacity: missing ? 1 : 0.4 }]}
              accessibilityRole="button"
            >
              {missing == null ? <ActivityIndicator color={t.onAccent} /> : <Text style={{ color: t.onAccent, fontWeight: '700' }}>Find cover art</Text>}
            </Pressable>
            <Text style={{ color: t.textFaint, fontSize: 12, textAlign: 'center' }}>
              Songs without an artist can’t be looked up. You can always set a cover yourself with “Edit song info”.
            </Text>
          </>
        )}
      </ScrollView>
    </StackScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.md, padding: 12 },
  card: { borderRadius: radius.lg, padding: 20, alignItems: 'center', gap: 8 },
  big: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  progressBox: { gap: 10 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6 },
  result: { borderRadius: radius.lg, padding: 16, gap: 4 },
  button: { minHeight: TOUCH + 4, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
});
