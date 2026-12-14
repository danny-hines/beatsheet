import { packCastPictures, type CastPackStrategy, type CastUse } from "./make.ts";
import type { CastMember } from "./types.ts";

/** A shared limit counts a camera sheet or clip once, and each other video and audio input once. */
export function pictureBudget(cap: number, shared: number | undefined, camera: "sheet" | "video" | undefined, videos: number, audio: number) {
  const remaining = shared === undefined ? Infinity : shared - Number(!!camera) - videos - audio;
  return Math.max(0, Math.min(cap - Number(camera === "sheet"), remaining));
}

/** Pack whole characters first when a shared limit would otherwise lose a prop or a set.
 * Keep all references on overflow so fitModel can explain it instead of silently dropping a role.
 */
export function sharedCastPictures(uses: CastUse[], cast: CastMember[] | undefined, strategy: CastPackStrategy, room: number, existing: Set<string>) {
  const pack = (mode: CastPackStrategy) => packCastPictures(uses, { cast, strategy: mode })
    .filter((p) => p.composite || p.setSheet || !existing.has(p.asset));
  const pictures = pack(strategy);
  if (pictures.length <= room || strategy === "combined") return pictures;
  const combined = pack("combined");
  return combined.length < pictures.length ? combined : pictures;
}
