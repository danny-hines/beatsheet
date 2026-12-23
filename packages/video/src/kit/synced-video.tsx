import { Video } from "@remotion/media";
import type { CSSProperties } from "react";
import { getRemotionEnvironment, OffthreadVideo } from "remotion";

type Props = {
  src: string;
  fit: "fill" | "cover";
  transparent?: boolean;
  trimBefore?: number;
};

const surface: CSSProperties = { display: "block", width: "100%", height: "100%" };

/** Camera tracking and replacement footage must advance on the same clock. In Player, decode
 * the frame requested by the composition. Tight drift limits on independent HTML videos can
 * cause a seek → buffering → seek loop. Keep the existing frame extractor for final exports. */
export function SyncedVideo({ src, fit, trimBefore, transparent }: Props) {
  if (getRemotionEnvironment().isPlayer) {
    return <Video src={src} muted trimBefore={trimBefore} style={surface} objectFit={fit}
      fallbackOffthreadVideoProps={{ pauseWhenBuffering: true, transparent }} />;
  }
  return <OffthreadVideo src={src} muted trimBefore={trimBefore} style={{ ...surface, objectFit: fit }}
    transparent={transparent} pauseWhenBuffering />;
}
