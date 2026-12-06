/**
 * Keyword → colour emoji matching for lyric words, shared by the Stack and Pop themes.
 */

/** System colour-emoji font stack (no web font is loaded for emoji). */
export const EMOJI_FONT = "'Segoe UI Emoji','Apple Color Emoji','Noto Color Emoji',sans-serif"

// ---------- keyword dictionary ----------

const GROUPS: [string, string][] = [
  ['❤️', 'love lover lovers lovin heart hearts baby babe darling sweetheart honey'],
  ['💔', 'broken break heartbreak heartbroken breakup shatter'],
  ['💓', 'heartbeat pulse'],
  ['🔥', 'fire burn flame flames hot heat lit blaze'],
  ['💸', 'money cash dollar bands racks rich pay spend bills'],
  ['🌙', 'night midnight moon tonight moonlight'],
  ['☀️', 'sun sunshine morning summer daylight'],
  ['🌅', 'sunset sunrise dawn'],
  ['🌧️', 'rain rainy storm thunder'],
  ['😢', 'tears tear cry sad sadness'],
  ['📱', 'phone call text ringing voicemail'],
  ['🚗', 'car drive ride highway road'],
  ['🎉', 'party celebrate'],
  ['💃', 'dance dancer dancefloor'],
  ['💋', 'kiss lips'],
  ['👀', 'eyes eye stare'],
  ['⏰', 'time clock hour minute tick'],
  ['♾️', 'forever always eternity'],
  ['🏠', 'home house'],
  ['☁️', 'sky cloud clouds'],
  ['⭐', 'star stars starlight'],
  ['🌊', 'ocean sea wave waves water tide'],
  ['🌹', 'rose roses flower flowers bloom'],
  ['🥀', 'alone lonely wither'],
  ['👻', 'ghost haunt haunted'],
  ['😈', 'devil demon demons sin hell wicked'],
  ['😇', 'angel angels heaven halo'],
  ['👑', 'crown king queen royal throne'],
  ['💎', 'diamond diamonds jewel'],
  ['🧴', 'perfume scent cologne'],
  ['🔄', 'karma again repeat circle'],
  ['😔', 'regret sorry guilt apologize'],
  ['💀', 'dead death die kill grave'],
  ['🏃', 'run runner escape chase'],
  ['🕊️', 'fly wings free freedom'],
  ['🚀', 'high higher rocket'],
  ['💨', 'smoke breath wind'],
  ['🧊', 'ice frozen freeze'],
  ['🥶', 'cold chill'],
  ['❄️', 'snow winter'],
  ['🪙', 'gold golden coin'],
  ['🎯', 'gun shoot shot bullet aim target trigger'],
  ['🍸', 'drink drunk tequila vodka whiskey'],
  ['🍷', 'wine'],
  ['🍾', 'champagne bottle'],
  ['🥂', 'cheers toast'],
  ['🎵', 'music song melody radio'],
  ['🎤', 'sing singer mic microphone'],
  ['🎶', 'rhythm beat chorus'],
  ['😂', 'laugh'],
  ['😊', 'smile happy'],
  ['🌍', 'world earth globe'],
  ['💍', 'ring marry married wedding'],
  ['🍀', 'luck lucky chance'],
  ['😴', 'sleep asleep bed'],
  ['💭', 'dream dreams dreamer'],
  ['🌈', 'rainbow color colour colors colours'],
  ['⚡', 'electric lightning shock'],
  ['🦋', 'butterfly butterflies'],
  ['🍬', 'sweet sugar candy'],
  ['🍒', 'cherry'],
  ['🐍', 'snake liar lie'],
  ['🎭', 'fake mask pretend'],
  ['🧠', 'mind brain think thought thoughts'],
  ['✈️', 'plane flight airport'],
  ['🌃', 'city town street streets downtown'],
  ['🏝️', 'island beach paradise'],
  ['💌', 'letter letters'],
  ['🔮', 'future fate destiny'],
  ['📸', 'photo picture camera'],
  ['👋', 'goodbye bye hello'],
  ['🤍', 'soul pure'],
  ['🙏', 'pray prayer god bless'],
  ['🪞', 'mirror reflection'],
  ['🎁', 'gift present'],
  ['🌌', 'universe space galaxy'],
  ['🫂', 'hug hold arms'],
  ['🤝', 'friend friends'],
  ['🕯️', 'candle'],
  ['🎢', 'crazy wild'],
  ['💥', 'boom explode bomb crash'],
  ['🏁', 'finish ending'],
  ['🚪', 'door leave gone'],
  ['🗝️', 'key keys'],
  ['🧭', 'lost'],
  ['🔊', 'loud scream shout'],
  ['🤫', 'quiet secret whisper'],
  ['💪', 'strong stronger'],
  ['🎆', 'fireworks'],
  ['🤡', 'fool clown'],
  ['👠', 'heels dress'],
  ['💄', 'lipstick makeup'],
  ['🌪️', 'tornado chaos'],
  ['🥵', 'sweat'],
  ['💯', 'real truth honest'],
  ['🩸', 'blood bleed'],
  ['🧸', 'teddy'],
  ['🎮', 'game play'],
  ['📺', 'tv screen'],
  ['🍭', 'lollipop'],
  ['🔐', 'lock locked'],
  ['🫧', 'bubble bubbles'],
  ['🎨', 'paint art'],
  ['🐺', 'wolf'],
  ['🌴', 'palm'],
  ['🍃', 'leaf leaves'],
  ['😡', 'mad angry rage'],
  ['🤯', 'mindblown insane'],
]

const DICT = new Map<string, string>(
  GROUPS.flatMap(([emoji, words]) => words.split(' ').map((w) => [w, emoji] as const)),
)

const norm = (w: string) => w.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}']/gu, '').replace(/^'+|'+$/g, '')

/** Keyword → emoji, with light stemming for plurals, -ing, -ed and dropped-g forms. */
export function emojiFor(raw: string): string | null {
  let w = norm(raw)
  if (w.length < 2) return null
  if (w.endsWith("in'")) w = w.slice(0, -1) + 'g'
  const hit = DICT.get(w)
  if (hit) return hit
  const cands: string[] = []
  if (w.endsWith('ies')) cands.push(w.slice(0, -3) + 'y')
  if (w.endsWith('es')) cands.push(w.slice(0, -2))
  if (w.endsWith('s') && !w.endsWith('ss')) cands.push(w.slice(0, -1))
  if (w.endsWith("'s")) cands.push(w.slice(0, -2))
  for (const suf of ['ing', 'ed', 'er']) {
    if (!w.endsWith(suf) || w.length < suf.length + 2) continue
    const base = w.slice(0, -suf.length)
    cands.push(base, base + 'e')
    if (base.length > 2 && base.at(-1) === base.at(-2)) cands.push(base.slice(0, -1))
    if (base.endsWith('i')) cands.push(base.slice(0, -1) + 'y')
  }
  for (const c of cands) {
    const e = DICT.get(c)
    if (e) return e
  }
  return null
}

export type WordEmoji = { char: string; /** Show the emoji before the word (else after). */ before: boolean }

/**
 * Emoji for the words of one line, keyed by word index. Only the first `max` matching
 * words get one, so a line never gets cluttered. Side alternates by word index.
 */
export function lineEmoji(words: { text: string }[], max = 2): Map<number, WordEmoji> {
  const out = new Map<number, WordEmoji>()
  for (let i = 0; i < words.length && out.size < max; i++) {
    const char = emojiFor(words[i].text)
    if (char) out.set(i, { char, before: i % 2 === 1 })
  }
  return out
}
