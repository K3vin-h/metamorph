// What the pane prototype keeps in $.state.
export type Label = {
  id: string;
  name: string;
  number: number;
  sentence: string;
  // Where it starts over the characters, and over the picture.
  col: number;
  row: number;
  picture: { col: number; row: number };
};

// One run of dist/chip/demo.js, or why it failed.
export type Drawing = { png: string; cells: string; labels: Label[]; error?: never } | { error: string; png?: never; cells?: never; labels?: never };

export type View = {
  mode: "picture" | "chars";
  layout: 1 | 2 | 3;
  block: string;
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
