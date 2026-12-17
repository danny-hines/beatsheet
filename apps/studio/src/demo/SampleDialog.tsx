import { useEffect, useRef } from "react";
import { ModalBackdrop } from "../components/ModalBackdrop";
import { recipePreviewUrl } from "../recipes";
import { mountSample } from "./player";
import { sampleMedia, sampleTimelines } from "./sample";
import "./demo.css";

export function SampleDialog({ close }: { close: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => mountSample(root.current!, sampleTimelines(), sampleMedia((id) => recipePreviewUrl(id)!)), []);
  return (
    <ModalBackdrop title="Try a sample edit" onClose={close}>
      <div className="modal sample-modal">
        <div className="modal-head">
          <h3>One cut, two formats</h3><span className="spacer" />
          <button onClick={close}>Done</button>
        </div>
        <div className="dialog-body">
          <div ref={root} className="cut-demo" />
        </div>
      </div>
    </ModalBackdrop>
  );
}
