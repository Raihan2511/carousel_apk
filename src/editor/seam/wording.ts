// What the export gate says, kept free of React so it can be unit-tested.

export interface CutCounts {
  /** Texts on a cut. */
  texts: number;
  /** Photos with a face on a cut. */
  photos: number;
  /** Of both, those with no fix. */
  stuck: number;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function sheetTitle({ texts, photos }: CutCounts): string {
  if (texts + photos === 0) return "Nothing on a cut";
  if (photos === 0) return `${count(texts, "text")} ${texts === 1 ? "sits" : "sit"} on a cut`;
  if (texts === 0) return photos === 1 ? "A face sits on a cut" : `Faces in ${photos} photos sit on a cut`;
  return "Text and faces sit on a cut";
}

/** What happens to them, and what Fix all can do about it. */
export function explain({ texts, photos, stuck }: CutCounts): string {
  const n = texts + photos;
  if (n === 0) return "Everything is clear now.";
  const parts: string[] = [];
  if (texts > 0) {
    const what = photos > 0 ? `Part of ${count(texts, "text")}` : `Part of ${texts === 1 ? "it" : "them"}`;
    parts.push(`${what} will land on the next slide or outside the picture.`);
  }
  if (photos > 0) {
    parts.push(photos === 1 ? "A face in 1 photo will be split between two slides." : `Faces in ${photos} photos will be split between two slides.`);
  }
  if (stuck < n) {
    if (texts > 0) parts.push(photos > 0 ? "Fix all moves the text and shifts the photos." : `Fix all moves ${n - stuck === 1 ? "it" : "them"} just inside a slide.`);
    else parts.push(`Fix all shifts the ${n - stuck === 1 ? "photo" : "photos"} a little.`);
  }
  if (stuck > 0) {
    parts.push(stuck === n ? "This cannot be fixed for you (locked, or too big)." : `${stuck} cannot be fixed for you (locked, or too big).`);
  }
  return parts.join(" ");
}
