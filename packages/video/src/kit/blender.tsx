import { BlenderSceneProps, checkBlenderMedia, interpolateQuad, selectBlenderPlate, type Asset, type BlenderPlate, type QuadCorners } from "@beatsheet/schema";
import { useMemo, type CSSProperties } from "react";
import { Freeze, Img } from "remotion";
import { SyncedVideo } from "./synced-video.tsx";
import { SceneProblem } from "../scene-problem.tsx";
import { useScene } from "./scene.tsx";
import { ScreenInsert } from "./screen.tsx";

export type { BlenderSceneProps } from "@beatsheet/schema";

// Remotion defaults to object-fit: contain. Fit exactly once so rounding a proxy's size cannot inset its edges.
const surface: CSSProperties = { display: "block", width: "100%", height: "100%", objectFit: "fill" };

/** Fit the glass inside the recording at native resolution. This keeps a landscape capture on a phone
 * from becoming an oversized portrait layer. ScreenInsert crops the excess before projecting the display. */
function displaySize({ screenWidth, screenHeight }: BlenderSceneProps, glass: BlenderPlate["surface"], asset?: Asset) {
  if (screenWidth && screenHeight) return { screenWidth, screenHeight };
  const w = asset?.width || 960, h = asset?.height || 600;
  const aspect = glass ? glass.width / glass.height : w / h;
  const width = screenWidth ?? (screenHeight ? screenHeight * aspect : Math.min(w, h * aspect));
  return {
    screenWidth: Math.max(1, Math.round(width)),
    screenHeight: screenHeight ?? Math.max(1, Math.round(width / aspect)),
  };
}

/** A pre-rendered camera move and its replaceable display share one shot clock and one contained viewport. */
export function BlenderScene({ plates, fit, screen, from, radius, glare, screenWidth, screenHeight, events, kit }: BlenderSceneProps) {
  const s = useScene();
  const { assets, width, height, duration, preview } = s;
  // Props can also come from a hand-edited shot. Validate the potentially long camera track once per change.
  const scene = useMemo(() => {
    const parsed = BlenderSceneProps.safeParse({ plates, fit, screen, from, radius, glare, screenWidth, screenHeight, events, kit });
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid Blender scene." };
    const props = parsed.data;
    try {
      checkBlenderMedia([...assets.values()], props, duration, preview);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
    const plate = selectBlenderPlate(props.plates, width, height);
    const scale = (props.fit === "cover" ? Math.max : Math.min)(width / plate.width, height / plate.height);
    return {
      props, plate, media: assets.get(plate.asset)!, replacement: props.screen ? assets.get(props.screen) : undefined,
      w: Math.round(plate.width * scale), h: Math.round(plate.height * scale),
    };
  }, [assets, duration, preview, width, height, plates, fit, screen, from, radius, glare, screenWidth, screenHeight, events, kit]);
  if (scene.error !== undefined) return <SceneProblem title="Blender scene" message={scene.error} />;

  const { props, plate, media, replacement, w, h } = scene;
  // Use the actual source frame at this timestamp. Interpolating across repeated frames (e.g. 24 → 30)
  // would slide the screen across a stationary bezel. Still plates can play for any duration.
  // A transition can keep this shot on screen after its end, past what was rendered: it holds the last frame there is.
  const skip = Math.round((props.from ?? 0) * s.fps);
  const last = Math.min(
    media.kind === "image" ? Infinity : Math.ceil((plate.frames * s.fps) / plate.fps - 1e-7) - 1,
    replacement?.kind === "video" ? Math.ceil(replacement.duration! * s.fps - 1e-7) - 1 - skip : Infinity,
  );
  const holding = s.frame > last && last >= 0 && s.frame >= Math.round(duration * s.fps);
  const at = holding ? last : s.frame;
  const frame = media.kind === "image" ? 0 : Math.floor(at * plate.fps / s.fps + 1e-7);
  const screenTime = (at + skip) / s.fps;
  if (frame >= plate.frames || (replacement?.kind === "video" && screenTime >= replacement.duration!)) {
    return <SceneProblem title="Blender scene" message="The render or screen recording ends before the shot." />;
  }
  const quad = plate.trackCorners && replacement ? interpolateQuad(plate.trackCorners, frame / plate.fps) : undefined;
  // ScreenInsert expects normalized coordinates in the full output. Its origin here is already the viewport's
  // top left, so only the scale changes. Clip off-plate corners before they reach a letterbox or another layer.
  const corners = quad?.map(([x, y]) => [x * w / width, y * h / height]) as QuadCorners | undefined;
  // Ordinary video proxies run at 30 fps and JPEG preview images lose alpha. Blender proxies keep both.
  const src = s.asset(plate.asset, media.blender ? undefined : "original");
  return (
    <Freeze frame={Number.isFinite(last) ? Math.max(0, last) : 0} active={holding}>
    <div style={{ position: "absolute", left: (width - w) / 2, top: (height - h) / 2, width: w, height: h, overflow: "hidden" }}>
      {media.kind === "image" ? (
        <Img src={src} style={surface} pauseWhenLoading />
      ) : (
        <SyncedVideo src={src} fit="fill" transparent={plate.transparent ?? media.blender?.transparent} />
      )}
      {corners && replacement && (
        <ScreenInsert asset={replacement.id} from={props.from} corners={corners}
          {...displaySize(props, plate.surface, replacement)}
          radius={props.radius} glare={props.glare} glow={0} feather={0} />
      )}
    </div>
    </Freeze>
  );
}
