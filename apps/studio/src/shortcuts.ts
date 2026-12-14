import { shortcut } from "./os";

// Several menus render in a portal or open without moving focus. Checking only the
// keyboard event's target would still allow shortcuts to change the cut behind them.
export function overlayOpen() {
  return !!document.querySelector('.modal-back, dialog[open], [role="dialog"], [role="menu"], .note-pop, .cut-panel, .agent-panel, .preview-menu.open');
}

type ShortcutGroup = { title: string; rows: [string[], string][] };

export function shortcutGroups(windows: boolean): ShortcutGroup[] {
  const keys = (key: string) => shortcut(key, windows);
  return [
    {
      title: "Playback",
      rows: [
        [["Space"], "Play or pause"],
        [["J", "K", "L"], "Reverse, stop, play forward. Repeat J or L to speed up."],
        [["←", "→"], `Step one frame, or hold ${keys("⇧")} for one second`],
        [["↑", "↓"], "Previous or next shot"],
        [["Home", "End"], "Go to the start or end"],
        [["Drag on timeline"], "Move the playhead"],
      ],
    },
    {
      title: "Editing",
      rows: [
        [["S", keys("⌘B")], "Split at the playhead"],
        [[keys("⌫")], "Delete selection and extend the previous shot"],
        [[keys("⇧⌫")], "Ripple delete to close the gap"],
        [[keys("⌘D")], "Duplicate selection"],
        [[keys("⌘C"), keys("⌘X"), keys("⌘V")], "Copy, cut, paste at the playhead"],
        [[keys("⌘Z")], "Undo"],
        [windows ? ["Ctrl+Y", keys("⇧⌘Z")] : [keys("⇧⌘Z")], "Redo"],
        [[",", "."], `Nudge one frame, or hold ${keys("⇧")} for ten frames`],
        [[keys("⌥,"), keys("⌥.")], "Slip footage one frame"],
        [["Drag shot"], "Move a shot or swap picture shots"],
        [[`${keys("⌘")}-drag shot`], "Slip footage under a shot"],
        [["Drag an edge"], "Move a cut without moving the footage"],
        [["1–9"], "Cut to a synced camera angle"],
      ],
    },
    {
      title: "Selection and marks",
      rows: [
        [[keys("⌘A")], "Select the whole track"],
        [[`${keys("⇧")}-click`], "Select a range of shots"],
        [[`${keys("⌘")}-click`], "Add or remove a shot from the selection"],
        [["Esc"], "Clear selection"],
        [["I", "O"], "Mark in and out on the cut or open media clip"],
        [[keys("⌥X")], "Clear in and out marks"],
      ],
    },
    {
      title: "Notes",
      rows: [
        [["N"], "Add a note to the selection or current shot"],
        [["Drag on frame"], "Note part of the picture"],
        [[`${keys("⇧")}-drag on ruler`], "Note a time range"],
      ],
    },
    {
      title: "Desktop app",
      rows: [
        [[keys("⌘N")], "New project"],
        [[keys("⇧⌘N")], "New cut"],
        [[keys("⇧⌘O")], "All projects"],
        [[keys("⇧⌘I")], "Add footage"],
        [[keys("⇧⌘R")], "Record screen"],
        [[keys("⌘E")], "Export"],
        [[keys("⌘,")], "Settings"],
      ],
    },
    { title: "Navigation", rows: [
      [[keys("⌘F")], "Search projects on Home"],
      [["?"], "Show or hide keyboard shortcuts"],
    ] },
  ];
}

// A single letter should find its key, not every description containing that letter.
// Accept written-out modifier names as well as the glyphs printed on a Mac keyboard.
function normalize(text: string) {
  return text.toLowerCase()
    .replace(/⌘|command/g, " cmd ").replace(/⇧/g, " shift ").replace(/⌥|option/g, " alt ")
    .replace(/⌫/g, " backspace ").replace(/←/g, " left ").replace(/→/g, " right ")
    .replace(/↑/g, " up ").replace(/↓/g, " down ").replace(/escape/g, "esc")
    .replace(/1–9/g, "1 2 3 4 5 6 7 8 9").replace(/[+\s-]+/g, " ").trim();
}

export function filterShortcuts(groups: ShortcutGroup[], query: string): ShortcutGroup[] {
  const search = normalize(query);
  if (!search) return groups;
  const terms = search.split(" ");
  return groups.map(({ title, rows }) => ({
    title,
    rows: rows.filter(([bindings, description]) => {
      const keys = normalize(bindings.join(" ")).split(" ");
      const text = normalize(`${title} ${description}`);
      return terms.every((term) => keys.includes(term) || (term.length > 1 && text.includes(term)));
    }),
  })).filter((group) => group.rows.length);
}
