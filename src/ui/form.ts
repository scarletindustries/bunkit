// Forms the way macOS's own settings windows draw them: titled, rounded groups of rows — a
// label on the left, the controls after it — with a footnote under each group, stacked in a
// column with System Settings' spacing.
//
// Two things this gets right that hand-built forms keep getting wrong. Section titles are in
// title case, never capitals (the HIG retired all-caps headers). And every piece of running
// text has a width it wraps at: a wrapping label with no width wraps nowhere, and its
// natural width is the whole sentence on one line — which quietly makes a window two
// thousand points wide.
//
// The measurements are System Settings' on macOS 27, taken from its window at 2x (see
// {@link FORM_METRICS}). macOS 27 drew the same forms tighter than 26 and BunKit's had drifted:
// switches half as big again as Apple's, hairlines run to the group's edge, titles out of line
// with the rows under them.
import { HStack, Separator, Spacer, VStack, type StackOptions } from "./layout.ts";
import { ControlSize, Label, Switch } from "./controls.ts";
import { LayoutAttribute, LayoutRelation } from "./appkit.ts";
import { objc } from "../objc.ts";
import type { View, ViewOptions } from "./view.ts";

/** One row of a {@link formSection}: a label, the controls, and a short note after them. */
export interface FormRow {
  /** What the row sets, on the left. Omit for a row that is all controls (a checkbox). */
  label?: string;
  /**
   * A view in the label's place — a name with a detail under it, say. Wins over `label`. In a
   * `trailing` section it sits at the leading edge, as a label does.
   */
  leading?: View;
  /**
   * The controls, in order. A {@link Switch} among them is made mini, as System Settings draws
   * a row's switch: AppKit's regular switch is 54 by 24 points on macOS 27, Apple's rows use
   * the 36 by 16 one.
   */
  controls: View[];
  /**
   * A short note, in secondary text — what the setting means. After the controls; in a
   * `trailing` section, under the label.
   */
  note?: string;
}

/** Options for {@link formSection}. */
export interface FormSectionOptions extends ViewOptions {
  /** The group's title, above it, in title case. */
  title?: string;
  /** Its rows, top to bottom. A view is a row as it is — a table, a line of text. */
  rows: (FormRow | View)[];
  /** A footnote under the group: why, or what to do. */
  footer?: string;
  /** How wide the labels column is, in points. Default 120. */
  labelWidth?: number;
  /**
   * The width of the group's column, in points — what the footnote wraps within. Default 560.
   * Give the column's real width: a footnote narrower than its column holds the column (and
   * so the window) to its own width.
   */
  textWidth?: number;
  /**
   * Where each row's controls sit. `"leading"` (the default): straight after a column of labels.
   * `"trailing"`: at the row's trailing edge, with the label — and the note, under it — at the
   * leading edge, as System Settings lays out its rows.
   */
  controls?: "leading" | "trailing";
}

/**
 * System Settings' form, measured on macOS 27 (points). Exported so a view that builds a group
 * of its own — a list whose rows come and go — draws it the same.
 */
export const FORM_METRICS = {
  /** A group's corner radius. Continuous, like every rounded shape Apple draws. */
  groupRadius: 12,
  /** A group's fill: a step up from the window. */
  groupFill: "quaternarySystemFill",
  /** Space between a row's edge and its contents, either side — and where its hairline stops. */
  rowInset: 10,
  /** Space between a row's tallest view and its top and bottom. */
  rowPadding: 7,
  /**
   * The shortest row: one line of text beside a switch. Apple's measure 36.5; a stack asked for
   * 36 lays out at 35.5, so this asks for 37.
   */
  rowHeight: 37,
  /** Between a group's title and the group. */
  titleGap: 10,
  /** Between a group and its footnote. */
  footerGap: 8,
} as const;

/**
 * How far apart {@link formColumn} stacks things, as System Settings does on macOS 27: groups
 * with no title sit close, a title gets air above it, and anything else (a row of buttons
 * under a group) sits in between.
 */
export const FORM_SPACING = {
  /** Before a group with no title. */
  group: 10,
  /** Before a group with a title: 56 points from one group to the next, title and all. */
  titled: 30,
  /** Before anything that is not a form section. */
  other: 20,
} as const;

/** What {@link formSection} made, so {@link formColumn} can space it. */
const SECTIONS = new WeakSet<View>();
/** The sections with a title. */
const TITLED = new WeakSet<View>();
/** Each {@link formColumn}'s first child: a column in a column is spaced by what it starts with. */
const FIRST = new WeakMap<View, View>();

/** How {@link formColumn} spaces a view: by what it is, or for a column, by what it starts with. */
function spacingBefore(view: View): number {
  const first = FIRST.get(view);
  if (first) return spacingBefore(first);
  return TITLED.has(view) ? FORM_SPACING.titled : SECTIONS.has(view) ? FORM_SPACING.group : FORM_SPACING.other;
}

/**
 * A titled, rounded group of rows with a footnote — one section of a settings window. Returns
 * the stack; put it in a {@link formColumn}. Rows are separated by hairlines inset from both of
 * the group's edges, and the title and footnote line up with the rows' text, as System Settings
 * draws them.
 */
export function formSection(options: FormSectionOptions): VStack {
  const labelWidth = options.labelWidth ?? 120;
  const textWidth = options.textWidth ?? 560;
  const trailing = options.controls === "trailing";
  const rows: View[] = [];
  options.rows.forEach((row, index) => {
    if (index > 0) rows.push(formSeparator());
    rows.push(
      !isRow(row) ? padded(row)
      : trailing ? trailingRow(row, labelWidth)
      : formRow(row, labelWidth, textWidth),
    );
  });
  const { rows: _r, labelWidth: _l, controls: _c, ...rest } = options;
  return formSectionAround(formGroup(rows), rest);
}

/** Options for {@link formSectionAround}: {@link FormSectionOptions} without the rows. */
export type FormSectionAroundOptions = Omit<FormSectionOptions, "rows" | "labelWidth" | "controls">;

/**
 * A section around a group built elsewhere — a {@link formGroup} whose rows come and go: the
 * title above it and the footnote under it, laid out and spaced exactly as {@link formSection}'s
 * are, {@link formColumn} included. Returns the section's stack.
 */
export function formSectionAround(group: View, options: FormSectionAroundOptions = {}): VStack {
  const textWidth = options.textWidth ?? 560;
  const children: View[] = [];
  if (options.title) children.push(formTitle(options.title));
  children.push(group);
  let footer: View | undefined;
  if (options.footer) {
    // Inset as the title is, and wrapped that much narrower, so it still fills its column
    // exactly: narrower than the column, it would hold the column to its own width.
    footer = formInset(formNote(options.footer, textWidth - 2 * FORM_METRICS.rowInset));
    children.push(footer);
  }
  const { title: _t, footer: _f, textWidth: _w, ...view } = options;
  const section = new VStack({ spacing: FORM_METRICS.titleGap, align: "fill", pack: "fill", ...view }, children);
  if (footer) section.native.setCustomSpacing_afterView_(FORM_METRICS.footerGap, group.native);
  SECTIONS.add(section);
  if (options.title) TITLED.add(section);
  return section;
}

/**
 * The rounded group itself, around rows already built — for a list that adds and removes rows
 * of its own (put a {@link formSeparator} between them). Side effect-free.
 */
export function formGroup(rows: View[]): VStack {
  return new VStack(
    { spacing: 0, align: "fill", pack: "fill", background: FORM_METRICS.groupFill, cornerRadius: FORM_METRICS.groupRadius },
    rows,
  );
}

/**
 * The hairline between two rows of a group, inset {@link FORM_METRICS.rowInset} from both of its
 * edges, as System Settings draws them on macOS 27. A class of its own so code that hides a row
 * can find the hairline above it: `above instanceof FormSeparator`.
 */
export class FormSeparator extends VStack {
  constructor() {
    super(
      { spacing: 0, padding: { left: FORM_METRICS.rowInset, right: FORM_METRICS.rowInset }, align: "fill", pack: "fill" },
      [new Separator()],
    );
  }
}

/** A new {@link FormSeparator}. */
export function formSeparator(): FormSeparator {
  return new FormSeparator();
}

/**
 * A column of form sections, spaced as System Settings spaces them ({@link FORM_SPACING}): 10
 * points before a group with no title, 30 before one with a title, 20 before anything else.
 * Takes the stack's options too — padding, `grow` — and makes a filled column that keeps its
 * slack at the bottom.
 *
 * The spacing is decided when the column is built, from what each child is — a column inside the
 * column by what it starts with. There is none after the last child, so whatever comes after the
 * column decides the gap. A view added later gets the `other` spacing.
 */
export function formColumn(children: View[], options: StackOptions = {}): VStack {
  const column = new VStack({ spacing: FORM_SPACING.other, align: "fill", pack: "start", ...options }, children);
  children.forEach((child, index) => {
    const before = children[index - 1];
    if (before) column.native.setCustomSpacing_afterView_(spacingBefore(child), before.native);
  });
  // Nothing after the last: a packed column's filler would otherwise bring a gap of its own, and a
  // column in a column put it under the gap the outer one keeps — 50 points where 30 was meant.
  const last = children.at(-1);
  if (last) column.native.setCustomSpacing_afterView_(0, last.native);
  if (children[0]) FIRST.set(column, children[0]);
  return column;
}

/**
 * A group's title, for a section built by hand: semibold, and moved in to line up with the rows'
 * text as {@link formSection}'s are. `trailing` views go at the far end — a count, a button.
 */
export function formTitle(text: string, trailing: View[] = []): View {
  const label = new Label({ text, font: { size: 13, weight: "semibold" } });
  if (trailing.length === 0) return formInset(label);
  return new HStack(
    { spacing: 8, padding: { left: FORM_METRICS.rowInset, right: FORM_METRICS.rowInset }, align: "center" },
    [label, new Spacer(), ...trailing],
  );
}

/** A line of running text for a form: secondary, wrapped at `width`. */
export function formNote(text: string, width = 560): Label {
  return new Label({ text, font: { size: 11 }, color: "secondaryLabel", wrap: true, maxWidth: width });
}

/**
 * A view moved in {@link FORM_METRICS.rowInset} either side, to line up with a group's text — as
 * a section's title and footnote are. For a footnote added to a section by hand: wrap its label
 * this many points narrower than the column. Side effect-free.
 */
export function formInset(view: View): VStack {
  return new VStack(
    { spacing: 0, padding: { left: FORM_METRICS.rowInset, right: FORM_METRICS.rowInset }, align: "fill", pack: "fill" },
    [view],
  );
}

/** One row: the label, the controls, a note, and a spacer that lets the row stretch. */
function formRow(row: FormRow, labelWidth: number, textWidth: number): HStack {
  const children: View[] = [];
  if (row.leading) {
    children.push(row.leading);
  } else if (row.label !== undefined) {
    children.push(new Label({ text: row.label, font: { size: 13 }, width: labelWidth }));
  }
  children.push(...rowControls(row.controls));
  if (row.note) {
    // Short, and wrapped narrow: a row's note says what the setting means in a few words. A
    // longer explanation is the section's footer.
    children.push(new Label({ text: row.note, font: { size: 11 }, color: "secondaryLabel", wrap: true, maxWidth: Math.min(textWidth, 200) }));
  }
  children.push(new Spacer());
  return held(new HStack({ spacing: 10, padding: rowPadding(), align: "center", minHeight: FORM_METRICS.rowHeight }, children));
}

/**
 * One row as System Settings lays it out: the label (and the note under it) at the leading
 * edge, a spacer, and the controls at the trailing edge. The label column wraps at
 * `labelWidth`, so a long note pushes the row taller, never the controls off the edge.
 */
function trailingRow(row: FormRow, labelWidth: number): HStack {
  const children: View[] = [];
  const name = row.leading ?? (row.label !== undefined ? new Label({ text: row.label, font: { size: 13 } }) : undefined);
  if (name && row.note) {
    children.push(
      new VStack({ spacing: 2, align: "leading", pack: "fill" }, [
        name,
        new Label({ text: row.note, font: { size: 11 }, color: "secondaryLabel", wrap: true, maxWidth: labelWidth }),
      ]),
    );
  } else if (name) {
    children.push(name);
  } else if (row.note) {
    children.push(new Label({ text: row.note, font: { size: 11 }, color: "secondaryLabel", wrap: true, maxWidth: labelWidth }));
  }
  children.push(new Spacer());
  children.push(...rowControls(row.controls));
  return held(new HStack({ spacing: 10, padding: rowPadding(), align: "center", minHeight: FORM_METRICS.rowHeight }, children));
}

/** A row's insets: {@link FORM_METRICS}' padding above and below, its inset either side. */
function rowPadding() {
  return {
    top: FORM_METRICS.rowPadding,
    bottom: FORM_METRICS.rowPadding,
    left: FORM_METRICS.rowInset,
    right: FORM_METRICS.rowInset,
  };
}

/** A row's controls, with any switch among them made mini. Side effect: sets those switches' size. */
function rowControls(controls: View[]): View[] {
  for (const control of controls) {
    if (control instanceof Switch) control.size = ControlSize.Mini;
  }
  return controls;
}

/**
 * Make a centred row keep its top and bottom insets, whatever is in it. Required constraints:
 * every view in the row stays at least {@link FORM_METRICS.rowPadding} from the row's top and
 * bottom, so the row is its tallest view plus the insets, and the shorter ones stay centred.
 *
 * Needed because the stack's own `edgeInsets` don't hold on this axis. In a stack whose views are
 * centred across it, `NSStackView` asks for the insets only at its hugging priority (250 by
 * default), as an *equality* per view, with nothing but `>= 0` required — so the row shrank to
 * its tallest view and the padding went (measured: a title over a two-line note sat 1 point under
 * the hairline above it, and a note wrapped narrower than it was measured lost its last line).
 * Raising that priority is no fix: the equalities of a 24-point switch and a 46-point label can't
 * both hold, and at 750 the switch won and the label was squashed to 6 points.
 *
 * Side effect: adds two constraints per view (not the spacer, which has no height of its own) and
 * keeps them alive with the row. Returns the row.
 */
function held(row: HStack): HStack {
  const views = row.children.filter((child) => !(child instanceof Spacer));
  for (const view of views) {
    for (const [first, second, attribute] of [
      [view.native, row.native, LayoutAttribute.Top],
      [row.native, view.native, LayoutAttribute.Bottom],
    ] as const) {
      // first.attr >= second.attr + inset, read as: the view's top is at least an inset below
      // the row's, and the row's bottom at least an inset below the view's.
      const c = objc.NSLayoutConstraint.constraintWithItem_attribute_relatedBy_toItem_attribute_multiplier_constant_(
        first, attribute, LayoutRelation.GreaterThanOrEqual, second, attribute, 1.0, FORM_METRICS.rowPadding,
      );
      c.setActive_(true);
      row.retainJS(c);
    }
  }
  return row;
}

/** A view given as a row, inset as the rows are. */
function padded(view: View): HStack {
  return new HStack({ spacing: 0, padding: rowPadding(), align: "fill", pack: "fill" }, [view]);
}

function isRow(row: FormRow | View): row is FormRow {
  return (row as FormRow).controls !== undefined;
}
