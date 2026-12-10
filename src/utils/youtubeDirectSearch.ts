/**
 * Direct Crash-Proof YouTube Music (WEB_REMIX) & YouTube InnerTube (WEB) Search Engine.
 * Menggantikan ketergantungan pencarian youtube-sr yang sering crash dengan error
 * "Cannot read properties of undefined (reading 'browseId')" pada lagu kolaborasi multi-artis,
 * serta memprioritaskan Official Studio Master / Album Track langsung dari YouTube Music.
 */

export interface DirectVideoItem {
  id: string;
  url: string;
  title: string;
  author: string;
  album?: string;
  durationMS: number;
  durationFormatted: string;
  thumbnail: string;
  views: number;
  isOfficialMusic: boolean;
}

/**
 * Menormalisasi spasi non-breaking (\u00A0) dari metadata Spotify/YouTube menjadi spasi standar
 */
export function normalizeWhitespace(text: string): string {
  return (text || '').replace(/[\u00A0\s]+/g, ' ').trim();
}

/**
 * Mengubah string durasi ("3:25", "03:25", "1:08:14", atau format lokal "3.25") menjadi milidetik
 */
export function parseDurationLabelToMS(label: string): number {
  const clean = normalizeWhitespace(label);
  if (!clean) return 0;
  if (!/^\d{1,2}[:.]\d{2}(?:[:.]\d{2})?$/.test(clean)) return 0;

  const parts = clean.split(/[:.]/).map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n))) return 0;

  if (parts.length === 3) {
    return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  }
  if (parts.length === 2) {
    return (parts[0] * 60 + parts[1]) * 1000;
  }
  return 0;
}

export function formatDurationMS(ms: number): string {
  if (!ms || ms <= 0) return '0:00';
  const totalSec = Math.round(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Kelompok kata kunci varian lagu.
 * - Jika lagu asli TIDAK meminta varian tersebut -> kandidat dengan kata tersebut DITOLAK.
 * - Jika lagu asli MEMINTA varian tersebut (misal "Speed Up Version" atau "DJ Desa Mix") ->
 *   kandidat yang memiliki varian yang sama mendapat skor prioritas tinggi.
 */
interface VariantGroup {
  name: string;
  triggersInRequest: string[];
  disallowedInCandidate: string[];
}

const VARIANT_GROUPS: VariantGroup[] = [
  {
    name: 'speed_up',
    triggersInRequest: ['speed up', 'sped up', 'nightcore'],
    disallowedInCandidate: ['speed up', 'sped up', 'nightcore', 'chipmunk'],
  },
  {
    name: 'slowed',
    triggersInRequest: ['slowed', 'reverb', 'vaporwave'],
    disallowedInCandidate: ['slowed', 'reverb', 'vaporwave'],
  },
  {
    name: 'remix_edit',
    triggersInRequest: ['remix', 'mix', 'dj ', 'dj-', 'bootleg', 'edit', 'vip', 'rework', 'koplo', 'jedag jedug', 'breakbeat'],
    disallowedInCandidate: [
      'remix',
      'bootleg',
      'bkb',
      ' edit',
      '[edit',
      '(edit',
      'edit]',
      'edit)',
      'jedag jedug',
      ' jj ',
      'breakbeat',
      'koplo',
      'dangdut version',
      'rework',
      'mashup',
      'hardstyle',
      'earrape',
      'bass boost',
      'bassboost',
      '8d audio',
      '8d ',
      '3d audio',
    ],
  },
  {
    name: 'dj',
    triggersInRequest: ['dj ', 'dj.', 'dj-', 'mix'],
    disallowedInCandidate: ['dj '],
  },
  {
    name: 'cover_genre',
    triggersInRequest: ['cover', 'rock version', 'pop punk', 'metal version', 'jazz version', 'reggae version'],
    disallowedInCandidate: [
      'cover',
      'rock version',
      'metal version',
      'pop punk',
      'jazz version',
      'reggae version',
      'tribute',
      'parody',
      'parodi',
    ],
  },
  {
    name: 'acoustic',
    triggersInRequest: ['acoustic', 'akustik', 'stripped', 'unplugged'],
    disallowedInCandidate: ['acoustic', 'akustik', 'unplugged'],
  },
  {
    name: 'live',
    triggersInRequest: ['live', 'concert', 'konser', 'session'],
    disallowedInCandidate: ['live at', 'live in', 'live version', 'live performance', 'live session', 'fancam', 'konser'],
  },
  {
    name: 'instrumental',
    triggersInRequest: ['instrumental', 'karaoke', 'minus one', 'backing track', 'off vocal'],
    disallowedInCandidate: ['instrumental', 'karaoke', 'minus one', 'backing track', 'off vocal'],
  },
];

const ALWAYS_DISALLOWED = ['1 hour', '10 hours', 'loop', 'reaction', 'snippet', 'teaser', 'trailer', 'ringtone'];

/**
 * Pencarian langsung ke YouTube Music Official Songs (WEB_REMIX).
 * Mengembalikan lagu studio resmi (Album / Topic Master) tanpa video klip fanmade atau cover.
 */
export async function searchYouTubeMusicSongs(query: string, limit = 8): Promise<DirectVideoItem[]> {
  const cleanQ = normalizeWhitespace(query);
  if (!cleanQ) return [];

  try {
    const res = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        Origin: 'https://music.youtube.com',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20261025.12.00',
            hl: 'en',
            gl: 'ID',
          },
        },
        query: cleanQ,
        params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D', // Filter khusus Official Songs di YouTube Music
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) return [];
    const data = (await res.json()) as Record<string, any>;
    const results: DirectVideoItem[] = [];
    const seen = new Set<string>();

    const walk = (node: any) => {
      if (!node || typeof node !== 'object' || results.length >= limit) return;

      const mr = node.musicResponsiveListItemRenderer;
      if (mr) {
        const videoId: string | undefined =
          mr?.playlistItemData?.videoId ||
          mr?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
            ?.playNavigationEndpoint?.watchEndpoint?.videoId;

        if (videoId && !seen.has(videoId)) {
          const cols = mr?.flexColumns || [];
          const titleRuns = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
          const metaRuns = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];

          const title = normalizeWhitespace(titleRuns.map((r: any) => r?.text || '').join(''));
          const fullMeta = normalizeWhitespace(metaRuns.map((r: any) => r?.text || '').join(''));
          const segments = fullMeta
            .split('•')
            .map((s) => normalizeWhitespace(s))
            .filter(Boolean);

          // Buang prefix tipe jika ada ("Song", "Lagu", "Single")
          if (segments.length > 1 && /^(song|lagu|video|single)$/i.test(segments[0])) {
            segments.shift();
          }

          let durationFormatted = '0:00';
          let durationMS = 0;
          if (segments.length > 0) {
            const lastSeg = segments[segments.length - 1];
            const parsedMs = parseDurationLabelToMS(lastSeg);
            if (parsedMs > 0) {
              durationMS = parsedMs;
              durationFormatted = lastSeg.replace(/\./g, ':');
              segments.pop();
            }
          }

          const author = segments[0] || 'YouTube Music';
          const album = segments[1] || undefined;
          const thumbs = mr?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
          const thumbnail =
            thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

          if (title) {
            seen.add(videoId);
            results.push({
              id: videoId,
              url: `https://www.youtube.com/watch?v=${videoId}`,
              title,
              author,
              album,
              durationMS,
              durationFormatted,
              thumbnail,
              views: 0,
              isOfficialMusic: true,
            });
          }
        }
        return;
      }

      if (Array.isArray(node)) {
        for (const item of node) walk(item);
      } else {
        for (const key of Object.keys(node)) walk(node[key]);
      }
    };

    walk(data);
    return results;
  } catch {
    return [];
  }
}

/**
 * Pencarian langsung ke YouTube InnerTube (WEB) yang aman dari bug browseId multi-kolaborator.
 */
export async function searchYouTubeWebVideos(query: string, limit = 12): Promise<DirectVideoItem[]> {
  const cleanQ = normalizeWhitespace(query);
  if (!cleanQ) return [];

  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        Origin: 'https://www.youtube.com',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20261027.01.00',
            hl: 'en',
            gl: 'ID',
          },
        },
        query: cleanQ,
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) return [];
    const data = (await res.json()) as Record<string, any>;
    const results: DirectVideoItem[] = [];
    const seen = new Set<string>();

    const walk = (node: any) => {
      if (!node || typeof node !== 'object' || results.length >= limit) return;

      const vr = node.videoRenderer;
      if (vr && typeof vr.videoId === 'string' && !seen.has(vr.videoId)) {
        const videoId = vr.videoId;
        const title = normalizeWhitespace(
          (vr?.title?.runs || []).map((r: any) => r?.text || '').join('') || vr?.title?.simpleText || ''
        );
        const author = normalizeWhitespace(
          (vr?.ownerText?.runs || []).map((r: any) => r?.text || '').join('') ||
            (vr?.longBylineText?.runs || []).map((r: any) => r?.text || '').join('') ||
            'YouTube'
        );
        const rawDur = normalizeWhitespace(
          vr?.lengthText?.simpleText || (vr?.lengthText?.runs || []).map((r: any) => r?.text || '').join('') || ''
        );
        const durationMS = parseDurationLabelToMS(rawDur);
        // Lewati live stream tanpa durasi
        if (!title || durationMS <= 0) return;

        const durationFormatted = rawDur.replace(/\./g, ':');
        const thumbs = vr?.thumbnail?.thumbnails || [];
        const thumbnail =
          thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

        const viewText =
          vr?.viewCountText?.simpleText ||
          (vr?.viewCountText?.runs || []).map((r: any) => r?.text || '').join('') ||
          '0';
        const views = Number(String(viewText).replace(/[^0-9]/g, '')) || 0;

        const badgesStr = JSON.stringify(vr?.ownerBadges || '');
        const isOfficialMusic =
          author.toLowerCase().includes('- topic') ||
          badgesStr.includes('OFFICIAL_ARTIST_BADGE') ||
          author.toLowerCase().endsWith('vevo');

        seen.add(videoId);
        results.push({
          id: videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title,
          author,
          durationMS,
          durationFormatted,
          thumbnail,
          views,
          isOfficialMusic,
        });
        return;
      }

      if (Array.isArray(node)) {
        for (const item of node) walk(item);
      } else {
        for (const key of Object.keys(node)) walk(node[key]);
      }
    };

    walk(data);
    return results;
  } catch {
    return [];
  }
}

/**
 * Mengambil detail metadata & durasi akurat untuk 1 URL/ID video YouTube via InnerTube VisionOS player
 * (Bebas crash browseId & sangat cepat ~200ms)
 */
export async function fetchYouTubeVideoDetailDirect(urlOrId: string): Promise<DirectVideoItem | null> {
  try {
    let videoId = urlOrId.trim();
    const match = videoId.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([a-zA-Z0-9_-]{11})/);
    if (match) videoId = match[1];
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

    const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'VISIONOS',
            clientVersion: '1.02',
            deviceMake: 'Apple',
            deviceModel: 'RealityDevice17,1',
            osName: 'visionOS',
            osVersion: '26.5.23O471',
            hl: 'en',
            gl: 'ID',
          },
        },
        videoId,
      }),
      signal: AbortSignal.timeout(2500),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    const vd = data?.videoDetails;
    if (!vd || !vd.title) return null;

    const durationSec = Number(vd.lengthSeconds) || 0;
    const durationMS = durationSec * 1000;
    const thumbs = vd?.thumbnail?.thumbnails || [];
    const thumbnail =
      thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    return {
      id: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: normalizeWhitespace(vd.title),
      author: normalizeWhitespace(vd.author || 'YouTube'),
      durationMS,
      durationFormatted: formatDurationMS(durationMS),
      thumbnail,
      views: Number(vd.viewCount) || 0,
      isOfficialMusic: String(vd.author || '').toLowerCase().includes('- topic'),
    };
  } catch {
    return null;
  }
}

/**
 * Menilai dan memilih audio paling akurat dari kandidat YouTube Music + YouTube Web.
 * Menjamin:
 * 1. Lagu studio resmi mendapatkan prioritas tertinggi (bukan cover, DJ edit, BKB, koplo, atau video fanmade).
 * 2. Jika user secara spesifik meminta varian (misal "Ngga Dulu - Speed Up Version" atau "DJ Desa Mix"),
 *    bot memilih varian yang diminta dengan durasi yang sesuai.
 */
export function selectBestStudioCandidate(
  candidates: DirectVideoItem[],
  rawTargetTitle: string,
  rawTargetAuthor: string,
  targetDurationMS?: number
): DirectVideoItem | null {
  if (!candidates || candidates.length === 0) return null;

  const targetTitle = normalizeWhitespace(rawTargetTitle);
  const targetAuthor = normalizeWhitespace(rawTargetAuthor);
  const reqFullLower = ` ${targetTitle} ${targetAuthor} `.toLowerCase();
  const reqTitleLower = ` ${targetTitle} `.toLowerCase();
  const targetSec = targetDurationMS ? Math.round(targetDurationMS / 1000) : 0;

  // Deteksi grup varian mana yang memang diminta secara eksplisit oleh user/playlist
  const requestedGroups = VARIANT_GROUPS.filter((g) =>
    g.triggersInRequest.some((kw) => reqFullLower.includes(kw))
  );
  const requestedGroupNames = new Set(requestedGroups.map((g) => g.name));

  // Kata kunci inti judul (tanpa keterangan dalam kurung / versi)
  const coreTitle = targetTitle
    .toLowerCase()
    .replace(/[\(\[\{].*?[\)\]\}]/g, ' ')
    .replace(/\b(studio version|original version|explicit|remastered|official|version|feat\.?|ft\.?)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const titleWords = coreTitle
    .split(' ')
    .filter((w) => w.length >= 2 && !['speed', 'sped', 'slowed', 'reverb', 'mix'].includes(w));

  const authorWords = targetAuthor
    .toLowerCase()
    .replace(/[^a-z0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !['and', 'the', 'feat', 'with'].includes(w));

  const scoreCandidate = (c: DirectVideoItem, maxDurationDiffSec: number): number | null => {
    const cTitleLower = ` ${c.title.toLowerCase()} `;
    const cAuthorLower = ` ${c.author.toLowerCase()} `;
    const cFullLower = `${cTitleLower} ${cAuthorLower}`;
    const cFullAlphaNum = cFullLower.replace(/[^a-z0-9\s]/gi, ' ').replace(/\s+/g, ' ');

    // 1. Tolak kata-kata yang selalu dilarang (1 hour loop, snippet, reaction, teaser)
    for (const bad of ALWAYS_DISALLOWED) {
      if (!reqFullLower.includes(bad) && cTitleLower.includes(bad)) {
        return null;
      }
    }

    // 2. Tolak varian tidak resmi (DJ edit, BKB, Rock Version, Cover, Slowed, Speed Up) KECUALI diminta di judul asli
    for (const group of VARIANT_GROUPS) {
      if (requestedGroupNames.has(group.name)) continue;
      const hasForbiddenVariant = group.disallowedInCandidate.some((kw) => cTitleLower.includes(kw));
      if (hasForbiddenVariant) {
        return null;
      }
    }

    // 3. Cek durasi (tolak snippet <= 45 detik untuk lagu normal)
    const cSec = c.durationMS ? Math.round(c.durationMS / 1000) : 0;
    if (targetSec > 60 && cSec > 0 && cSec <= 45) {
      return null;
    }
    if (targetSec > 0 && cSec > 0) {
      const diff = Math.abs(cSec - targetSec);
      if (diff > maxDurationDiffSec) {
        return null;
      }
    }

    // 4. Wajib cocok kata kunci judul inti agar tidak pernah memutar lagu yang berbeda!
    if (titleWords.length > 0) {
      const matchedTitle = titleWords.filter((w) => cFullAlphaNum.includes(w)).length;
      const minRequired = titleWords.length <= 2 ? titleWords.length : Math.ceil(titleWords.length * 0.6);
      if (matchedTitle < minRequired) {
        return null;
      }
    }

    // 5. Jika nama artis diketahui, cek kesesuaian artis (minimal 1 artis kolaborator cocok)
    let matchedAuthors = 0;
    if (authorWords.length > 0) {
      const compactFull = cFullAlphaNum.replace(/\s+/g, '');
      for (const aw of authorWords) {
        if (cFullAlphaNum.includes(aw) || (aw.length >= 4 && compactFull.includes(aw))) {
          matchedAuthors++;
        }
      }
      if (matchedAuthors === 0) {
        return null;
      }
    }

    let score = 100;

    // Bonus besar untuk Official Studio Master dari YouTube Music / Topic Channel
    if (c.isOfficialMusic) {
      score += 65;
    }

    // Akurasi durasi (semakin dekat ke detik asli Spotify, semakin tinggi skornya)
    if (targetSec > 0 && cSec > 0) {
      const diff = Math.abs(cSec - targetSec);
      if (diff <= 3) score += 35;
      else if (diff <= 10) score += 20;
      score -= diff * 1.5;
    }

    // Bonus kesesuaian penuh varian yang diminta (misal user minta "Speed Up Version", kandidat juga "Speed Up")
    for (const reqGroup of requestedGroups) {
      const reqInTitle = reqGroup.triggersInRequest.some((kw) => reqTitleLower.includes(kw));
      if (!reqInTitle) continue;
      const candidateHasRequestedVariant = reqGroup.triggersInRequest.some((kw) => cTitleLower.includes(kw));
      if (candidateHasRequestedVariant) {
        score += 80;
      } else {
        score -= 85;
      }
    }

    // Bonus kecocokan jumlah artis kolaborator & judul bersih
    score += Math.min(matchedAuthors * 15, 45);
    if (coreTitle && c.title.toLowerCase().trim() === coreTitle && requestedGroups.length === 0) {
      score += 25;
    }
    if (cTitleLower.includes('official audio')) score += 25;
    else if (cTitleLower.includes('official lyric') || cTitleLower.includes('official music video')) score += 12;

    // Penalti ringan untuk video klip panjang/event jika tersedia audio album murni
    if (
      !reqFullLower.includes('official song of') &&
      (cTitleLower.includes('official song of') || cTitleLower.includes('behind the scene'))
    ) {
      score -= 25;
    }

    return score;
  };

  // Pass 1: Toleransi durasi ketat (maks 35 detik) untuk akurasi studio
  const strictScored: { item: DirectVideoItem; score: number }[] = [];
  for (const c of candidates) {
    const s = scoreCandidate(c, 35);
    if (s !== null) strictScored.push({ item: c, score: s });
  }
  if (strictScored.length > 0) {
    strictScored.sort((a, b) => b.score - a.score);
    return strictScored[0].item;
  }

  // Pass 2: Toleransi durasi menengah (maks 75 detik, misal MV dengan intro pendek), TETAP wajib lolos filter anti-remix/cover & cocok judul+artis!
  const relaxedScored: { item: DirectVideoItem; score: number }[] = [];
  for (const c of candidates) {
    const s = scoreCandidate(c, 75);
    if (s !== null) relaxedScored.push({ item: c, score: s });
  }
  if (relaxedScored.length > 0) {
    relaxedScored.sort((a, b) => b.score - a.score);
    return relaxedScored[0].item;
  }

  return null;
}

/**
 * Mencari lagu studio terbaik secara paralel dari YouTube Music Official Songs + YouTube Web Videos
 */
export async function findBestYouTubeStudioTrack(
  title: string,
  author: string,
  durationMS?: number,
  customQuery?: string
): Promise<DirectVideoItem | null> {
  const cleanTitle = normalizeWhitespace(title);
  const cleanAuthor = normalizeWhitespace(author);
  const searchQuery = normalizeWhitespace(customQuery || `${cleanAuthor} ${cleanTitle}`);

  // Jalankan pencarian YouTube Music Songs (Official Master) & YouTube Web secara paralel agar cepat & komprehensif
  const [ytmSongs, ytWebVideos] = await Promise.all([
    searchYouTubeMusicSongs(searchQuery, 8),
    searchYouTubeWebVideos(searchQuery, 10),
  ]);

  // Gabungkan kandidat (prioritaskan YTM Songs terlebih dahulu, hindari duplikat videoId)
  const combined: DirectVideoItem[] = [];
  const seen = new Set<string>();
  for (const item of [...ytmSongs, ...ytWebVideos]) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      combined.push(item);
    }
  }

  let best = selectBestStudioCandidate(combined, cleanTitle, cleanAuthor, durationMS);
  if (best) return best;

  // Fallback query: jika multi-artis terlalu panjang, coba dengan artis utama pertama + judul bersih
  const primaryArtist = cleanAuthor.split(/[,&\/]/)[0]?.trim() || cleanAuthor;
  const shortTitle = cleanTitle.replace(/\s*-\s*studio version/i, '').trim();
  const altQuery = normalizeWhitespace(`${primaryArtist} ${shortTitle}`);
  if (altQuery && altQuery.toLowerCase() !== searchQuery.toLowerCase()) {
    const [altYtm, altWeb] = await Promise.all([
      searchYouTubeMusicSongs(altQuery, 6),
      searchYouTubeWebVideos(altQuery, 8),
    ]);
    const altCombined: DirectVideoItem[] = [];
    for (const item of [...altYtm, ...altWeb]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        altCombined.push(item);
      }
    }
    best = selectBestStudioCandidate(altCombined, cleanTitle, primaryArtist, durationMS);
  }

  return best;
}
