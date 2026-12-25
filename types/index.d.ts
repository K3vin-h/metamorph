// What the pane prototype keeps in $.state.
export type Label = {
  id: string;
  name: string;
  // A real session's numbers come as the chip writes them, such as "1.2k" or "unknown".
  number: number | string;
  sentence: string;
  // Where it starts over the characters, and over the picture.
  col: number;
  row: number;
  picture: { col: number; row: number };
};

export type Frame = { png: string; cells: string };

// One run of dist/chip/demo.js (one selection) or dist/chip/session.js (every block's), or why it failed.
export type Drawing =
  | (Frame & { labels: Label[]; frames?: never; status?: never; notices?: never; error?: never })
  | { frames: Record<string, Frame>; labels: Label[]; status: string; notices: string[]; png?: never; cells?: never; error?: never }
  | { error: string; png?: never; cells?: never; frames?: never; labels?: never; status?: never; notices?: never };

export type View = {
  // The running session's facts, or the made-up data of /metamorph demo.
  source: "session" | "demo";
  mode: "picture" | "chars";
  layout: 1 | 2 | 3;
  block: string;
  // Raised by "r" and /metamorph, so that an older read is never shown.
  reads: number
  drawings: Record<string, Drawing>;
  // The command to paste, when New terminal could not open one.
  command: string;
  // Whether that command reached the clipboard.
  copied: boolean;
};

declare module "claude-code" {
  interface PluginState {
    metamorph: { view: View };
  }
}
