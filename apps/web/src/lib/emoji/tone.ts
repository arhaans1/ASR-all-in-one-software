// Not the handshake between two people holding hands: only they get the tone.
const BASE = /(?!\u{1F91D}\u200D)(\p{Emoji_Modifier_Base})\uFE0F?/gu;

/** An emoji in a skin tone (1 light to 5 dark, 0 none): the tone goes after every hand or person in it. */
export function withTone(emoji: string, tone: number): string {
  if (tone < 1 || tone > 5) return emoji;
  return emoji.replace(BASE, `$1${String.fromCodePoint(0x1f3fa + tone)}`);
}
