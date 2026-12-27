export type Want = {
  view: "agents" | "flame" | "timeline" | "steps";
  /** null is the whole session. */
  agent: string | null;
  part: string;
  step: number;
  measure: "time" | "tokens";
  only: "" | "failed";
  at: number;
};

export type Tone = "name" | "value" | "bad" | "dim" | "gray" | "white";

export type PaneRow = {
  key: string;
  label: string;
  text: string;
  /** `text` is never cut: it takes a line of its own when it does not fit. */
  isWhole?: boolean;
  end: string;
  bar: number | null;
  tone: "plain" | "bad";
  go: Want | null;
  detail: string[];
  /** The turn that starts here. */
  head?: string;
};

export type Chip = {
  columns: number;
  rows: number;
  /** base64, one of the two, without text. */
  png?: string;
  cells?: string;
  /** Some block's art is drawn brighter, for a new step of its agent. */
  isLit: boolean;
  words: { key?: string; text: string; col: number; row: number; tone: Tone; isBold: boolean }[];
  blocks: { key: string; label: string; col: number; row: number; w: number; h: number; go: Want }[];
};

export type Answer = {
  revision: number;
  running: boolean;
  ticking: boolean;
  head: string;
  status: string;
  state: Want;
  gone: string;
  title: string;
  sub: string;
  nums: { value: string; label: string }[];
  rows: PaneRow[];
  more: { at: number; shown: number; total: number } | null;
  note: string;
  back: Want | null;
  up: Want | null;
  down: Want | null;
  chip: Chip | null;
  lines: { text: string; tone: Tone }[][] | null;
  notices: string[];
  /** Steps only: the All / Failed switch has something to show. */
  hasFailed: boolean;
  /** Which settings file the program found, the smaller the better. Not sent for made-up data. */
  settings?: number;
};

/** What one size of the pane shows. `wish` is what was asked for, `session` whose facts these are. */
export type Shown = { session: string; wish: string } & ({ answer: Answer; error?: undefined } | { error: string; answer?: undefined });

export type View = {
  source: "session" | "demo";
  mode: "chars" | "picture";
  want: Want;
  /** Counts the wishes: an older drawing is never shown again without a run. */
  turn: number;
  keys: boolean;
  /** The notices behind the small "i" are shown. */
  info: boolean;
  shown: Record<string, Shown>;
  command: string;
  copied: boolean;
};

declare module "claude-code" {
  interface PluginState {
    metamorph: { view: View };
  }
}
