import { router } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Alert } from 'react-native';

import { addToPlaylist, createPlaylist, listPlaylists } from '@/db/playlists';
import type { Track } from '@/db/queries';
import { deleteTracks } from '@/services/library/manage';
import { addToQueue, addTracksToQueue, playNext, playNextTracks, playTracks } from '@/services/playback/PlaybackService';
import { useLibraryVersion } from '@/state/library';

import { showPrompt, showSheet, type SheetOption } from './Sheet';

const bump = () => useLibraryVersion.getState().bump();

/** Open the song info editor for one or more songs. */
export function editTracks(ids: number[]) {
  if (ids.length) router.push({ pathname: '/edit-track', params: { ids: ids.join(',') } });
}

/**
 * Track actions menu (spec 5, Library long-press). `extra` options go first (e.g. playlist
 * reordering). `onSelect` adds "Select" to start choosing several songs (lists that support it).
 */
export function showTrackActions(db: SQLiteDatabase, track: Track, extra: SheetOption[] = [], onSelect?: () => void) {
  const options: SheetOption[] = [
    ...extra,
    { label: 'Play next', icon: 'play-forward-outline', onPress: () => playNext(track) },
    { label: 'Add to queue', icon: 'list-outline', onPress: () => addToQueue(track) },
    { label: 'Add to playlist', icon: 'add-circle-outline', onPress: () => void pickPlaylist(db, [track.id], track.title) },
  ];
  if (onSelect) options.push({ label: 'Select', icon: 'checkmark-circle-outline', onPress: onSelect });
  if (track.album) {
    options.push({
      label: 'Go to album',
      icon: 'disc-outline',
      onPress: () => router.push({ pathname: '/album', params: { name: track.album!, artist: track.album_artist ?? track.artist ?? '' } }),
    });
  }
  if (track.artist) {
    options.push({ label: 'Go to artist', icon: 'person-outline', onPress: () => router.push({ pathname: '/artist', params: { name: track.artist! } }) });
  }
  options.push({ label: 'Edit song info', icon: 'create-outline', onPress: () => editTracks([track.id]) });
  options.push({ label: 'Delete from library', icon: 'trash-outline', destructive: true, onPress: () => confirmDelete(db, [track]) });

  showSheet({
    title: track.title,
    subtitle: [track.artist, track.album].filter(Boolean).join(' · ') || undefined,
    artwork: { uri: track.artwork_uri, seed: track.album ?? track.title },
    options,
  });
}

/**
 * Actions for several selected songs. `extra` options (e.g. "Remove from this playlist")
 * go first; `done` runs after any action so the screen can leave selection mode.
 */
export function showBatchActions(db: SQLiteDatabase, tracks: Track[], done: () => void, extra: SheetOption[] = []) {
  if (!tracks.length) return;
  const n = tracks.length;
  const after = (fn: () => void) => () => {
    fn();
    done();
  };
  showSheet({
    title: `${n} ${n === 1 ? 'song' : 'songs'} selected`,
    options: [
      ...extra.map((o) => ({ ...o, onPress: after(o.onPress) })),
      { label: 'Play', icon: 'play-outline', onPress: after(() => playTracks(tracks, 0)) },
      { label: 'Play next', icon: 'play-forward-outline', onPress: after(() => playNextTracks(tracks)) },
      { label: 'Add to queue', icon: 'list-outline', onPress: after(() => addTracksToQueue(tracks)) },
      {
        label: 'Add to playlist',
        icon: 'add-circle-outline',
        onPress: () => void pickPlaylist(db, tracks.map((t) => t.id), `${n} ${n === 1 ? 'song' : 'songs'}`, done),
      },
      { label: 'Edit song info', icon: 'create-outline', onPress: after(() => editTracks(tracks.map((t) => t.id))) },
      { label: 'Delete from library', icon: 'trash-outline', destructive: true, onPress: () => confirmDelete(db, tracks, done) },
    ],
  });
}

/** "Add to playlist": choose an existing playlist or create one. `done` runs once added. */
export async function pickPlaylist(db: SQLiteDatabase, trackIds: number[], what: string, done?: () => void) {
  const playlists = await listPlaylists(db);
  const add = async (id: number) => {
    await addToPlaylist(db, id, trackIds);
    bump();
    done?.();
  };
  showSheet({
    title: 'Add to playlist',
    subtitle: what,
    options: [
      {
        label: 'New playlist',
        icon: 'add',
        onPress: () =>
          showPrompt({
            title: 'Give your playlist a name',
            placeholder: 'My playlist',
            confirmLabel: 'Create',
            onSubmit: async (name) => add(await createPlaylist(db, name)),
          }),
      },
      ...playlists.map<SheetOption>((p) => ({
        label: `${p.name}  ·  ${p.track_count}`,
        icon: 'musical-notes-outline',
        onPress: () => void add(p.id),
      })),
    ],
  });
}

function confirmDelete(db: SQLiteDatabase, tracks: Track[], done?: () => void) {
  if (!tracks.length) return;
  const single = tracks.length === 1 ? tracks[0] : null;
  const owned = tracks.filter((t) => t.source !== 'device').length;
  const onDevice = tracks.length - owned;
  let message: string;
  if (single) {
    message =
      single.source !== 'device'
        ? `"${single.title}" will be removed from Local Tunes and its file deleted from app storage.`
        : `"${single.title}" will be removed from the Local Tunes library. The file stays on your device.`;
  } else {
    const parts = [`${tracks.length} songs will be removed from Local Tunes.`];
    if (owned) {
      parts.push(
        owned === tracks.length
          ? 'Their files will be deleted from app storage.'
          : `The ${owned} imported or downloaded ${owned === 1 ? 'file' : 'files'} will be deleted from app storage.`,
      );
    }
    if (onDevice) {
      parts.push(
        onDevice === tracks.length
          ? 'The files stay on your device.'
          : `The ${onDevice} ${onDevice === 1 ? 'file' : 'files'} on this phone ${onDevice === 1 ? 'stays' : 'stay'} on your device.`,
      );
    }
    message = parts.join(' ');
  }
  Alert.alert(single ? 'Delete song?' : `Delete ${tracks.length} songs?`, message, [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Delete',
      style: 'destructive',
      onPress: async () => {
        try {
          await deleteTracks(db, tracks);
        } catch (e) {
          Alert.alert('Couldn’t delete', e instanceof Error ? e.message : String(e));
        }
        done?.();
      },
    },
  ]);
}
