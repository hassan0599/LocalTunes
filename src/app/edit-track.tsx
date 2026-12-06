import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { router, Stack, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { CoverImage } from '@/components/CoverImage';
import { radius, TOUCH, useTheme } from '@/components/theme';
import { cleanGenre, getTracksByIds, updateTrackInfo, type Track, type TrackEdit } from '@/db/queries';
import { imageExtension, setCoverFromFile } from '@/services/library/manage';
import { refreshQueueTracks } from '@/services/playback/PlaybackService';
import { useLibraryVersion } from '@/state/library';

type Field = 'title' | 'artist' | 'album' | 'album_artist' | 'track_no' | 'genre';

const FIELDS: { key: Field; label: string; hint?: string; single?: boolean; numeric?: boolean }[] = [
  { key: 'title', label: 'Title', single: true },
  { key: 'artist', label: 'Artist' },
  { key: 'album', label: 'Album' },
  { key: 'album_artist', label: 'Album artist', hint: 'Keeps an album with several artists together' },
  { key: 'track_no', label: 'Track number', single: true, numeric: true },
  { key: 'genre', label: 'Genre', hint: 'Separate several with commas: Jazz, Swing' },
];

type Values = Record<Field, string>;

const asText = (v: string | number | null | undefined) => (v == null ? '' : String(v));

interface PickedCover {
  file: File;
  ext: string;
  uri: string;
}

/** Edit the info of one song, or the shared fields of several (artist, album, genre, cover). */
export default function EditTrackScreen() {
  const t = useTheme();
  const db = useSQLiteContext();
  const raw = useLocalSearchParams<{ ids?: string }>().ids ?? '';
  const ids = useMemo(
    () => [...new Set(raw.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))],
    [raw],
  );
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [values, setValues] = useState<Values>({ title: '', artist: '', album: '', album_artist: '', track_no: '', genre: '' });
  const [mixed, setMixed] = useState<Set<Field>>(new Set());
  const [touched, setTouched] = useState<Set<Field>>(new Set());
  const [cover, setCover] = useState<PickedCover | null>(null);
  const [saving, setSaving] = useState(false);
  /** Set once saved or discarded, so leaving the screen isn't stopped any more. */
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let alive = true;
    getTracksByIds(db, ids).then(
      (rows) => {
        if (!alive) return;
        const v = {} as Values;
        const m = new Set<Field>();
        for (const { key } of FIELDS) {
          const all = rows.map((r) => asText(r[key]));
          const same = all.every((x) => x === all[0]);
          v[key] = same ? (all[0] ?? '') : '';
          if (!same) m.add(key);
        }
        setValues(v);
        setMixed(m);
        setTracks(rows);
      },
      (e) => {
        console.warn('edit: load failed', e);
        if (alive) setTracks([]);
      },
    );
    return () => {
      alive = false;
    };
  }, [db, ids]);

  const single = tracks?.length === 1;
  const dirty = touched.size > 0 || !!cover;

  // Ask before throwing away changes (back button, gesture, header back).
  const allowLeaving = usePreventRemove(dirty && !leaving, ({ repeat }) =>
    Alert.alert('Discard changes?', 'Your changes to the song info haven’t been saved.', [
      { text: 'Keep editing', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          setLeaving(true);
          repeat();
        },
      },
    ]),
  );

  const change = (key: Field, text: string) => {
    setValues((v) => ({ ...v, [key]: text }));
    setTouched((s) => new Set(s).add(key));
  };

  const pickCover = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: 'image/*', copyToCacheDirectory: true, multiple: false });
      if (res.canceled || !res.assets[0]) return;
      const asset = res.assets[0];
      const fromName = /\.(png|jpe?g|webp)$/i.exec(asset.name)?.[1].toLowerCase();
      const ext = imageExtension(asset.mimeType) ?? (fromName === 'jpeg' ? 'jpg' : fromName) ?? null;
      if (!ext) {
        Alert.alert('Can’t use this file', 'Choose a JPEG, PNG or WebP image.');
        return;
      }
      setCover({ file: new File(asset.uri), ext, uri: asset.uri });
    } catch (e) {
      Alert.alert('Couldn’t open the image', e instanceof Error ? e.message : String(e));
    }
  };

  const save = async () => {
    if (!tracks?.length || saving) return;
    const edit: TrackEdit = {};
    for (const key of touched) {
      const text = values[key].trim();
      // A field that differs between the songs and was left empty keeps each song's own value.
      if (!text && mixed.has(key)) continue;
      if (key === 'title') {
        if (!text) {
          Alert.alert('Title needed', 'A song needs a title.');
          return;
        }
        edit.title = text;
      } else if (key === 'track_no') {
        if (text && !/^\d{1,4}$/.test(text)) {
          Alert.alert('Track number', 'Use a whole number, like 3, or leave it empty.');
          return;
        }
        edit.track_no = text ? Number(text) || null : null;
      } else if (key === 'genre') {
        edit.genre = cleanGenre(text);
      } else {
        edit[key] = text || null;
      }
    }
    setSaving(true);
    try {
      const trackIds = tracks.map((tr) => tr.id);
      if (Object.keys(edit).length) await updateTrackInfo(db, trackIds, edit);
      if (cover) await setCoverFromFile(db, trackIds, cover.file, cover.ext);
      useLibraryVersion.getState().bump();
      await refreshQueueTracks();
      setLeaving(true);
      allowLeaving();
      router.back();
    } catch (e) {
      Alert.alert('Couldn’t save', e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const header = (
    <Stack.Screen
      options={{
        title: single ? 'Edit song info' : tracks?.length ? `Edit ${tracks.length} songs` : 'Edit songs',
        headerRight: () =>
          saving ? (
            <ActivityIndicator color={t.accent} style={{ width: TOUCH }} accessibilityLabel="Saving" />
          ) : (
            <Pressable onPress={save} disabled={!dirty || !tracks?.length} hitSlop={8} style={styles.save} accessibilityRole="button" accessibilityLabel="Save">
              <Text style={{ color: t.accent, fontWeight: '700', fontSize: 16, opacity: dirty ? 1 : 0.4 }}>Save</Text>
            </Pressable>
          ),
      }}
    />
  );

  if (!tracks) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        {header}
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }
  if (!tracks.length) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        {header}
        <Text style={{ color: t.textMuted }}>These songs are no longer in your library.</Text>
      </View>
    );
  }

  const first = tracks[0];
  const currentArt = tracks.find((tr) => tr.artwork_uri)?.artwork_uri ?? null;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: t.bg }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      {header}
      <View style={styles.coverRow}>
        <CoverImage uri={cover?.uri ?? currentArt} seed={first.album ?? first.title} size={120} />
        <View style={{ flex: 1, gap: 8 }}>
          <Pressable
            onPress={pickCover}
            style={({ pressed }) => [styles.coverBtn, { backgroundColor: pressed ? t.elevated : t.surface }]}
            accessibilityRole="button"
            accessibilityLabel={single ? 'Choose a cover image' : `Choose a cover image for all ${tracks.length} songs`}
          >
            <Text style={{ color: t.text, fontWeight: '600' }}>{cover ? 'Choose another image' : 'Change cover'}</Text>
          </Pressable>
          {cover ? (
            <Pressable onPress={() => setCover(null)} style={styles.coverBtn} accessibilityRole="button">
              <Text style={{ color: t.textMuted, fontWeight: '600' }}>Keep the current cover</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {!single && (
        <Text style={[styles.note, { color: t.textMuted }]}>
          Changes apply to all {tracks.length} songs. Fields you leave alone, and empty fields marked “Different on each song”, keep
          each song’s own value.
        </Text>
      )}

      {FIELDS.filter((f) => single || !f.single).map((f) => (
        <View key={f.key} style={styles.field}>
          <Text style={[styles.label, { color: t.textMuted }]}>{f.label}</Text>
          <TextInput
            value={values[f.key]}
            onChangeText={(v) => change(f.key, v)}
            placeholder={mixed.has(f.key) ? 'Different on each song' : f.key === 'title' ? 'Required' : 'None'}
            placeholderTextColor={t.textFaint}
            keyboardType={f.numeric ? 'number-pad' : 'default'}
            autoCapitalize={f.numeric ? 'none' : 'words'}
            autoCorrect={false}
            maxLength={f.numeric ? 4 : 300}
            selectionColor={t.accent}
            style={[styles.input, { color: t.text, backgroundColor: t.surface, borderColor: touched.has(f.key) ? t.accent : t.border }]}
            accessibilityLabel={f.label}
            accessibilityHint={f.hint}
          />
          {!!f.hint && <Text style={[styles.hint, { color: t.textFaint }]}>{f.hint}</Text>}
        </View>
      ))}

      <Text style={[styles.note, { color: t.textFaint }]}>
        {single
          ? 'Saved in Local Tunes only: the music file itself isn’t changed.'
          : 'Saved in Local Tunes only: the music files themselves aren’t changed.'}
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  content: { padding: 16, gap: 16, paddingBottom: 48 },
  coverRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  coverBtn: { minHeight: TOUCH, borderRadius: radius.md, justifyContent: 'center', paddingHorizontal: 14 },
  note: { fontSize: 13 },
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: '600' },
  input: { minHeight: TOUCH + 4, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: 12, fontSize: 16 },
  hint: { fontSize: 12 },
  save: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
});
