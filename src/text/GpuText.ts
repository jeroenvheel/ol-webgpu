/**
 * Labels of one layer, drawn on the GPU: keeps the current label set, lays
 * out a new one when the view or the data changes (a slice per frame),
 * resolves decluttering and fades, and answers hit detection for labels.
 * The backends only upload and draw what `frame()` returns.
 */
import type {FeatureLike} from 'ol/Feature.js';
import type {FrameState} from 'ol/Map.js';
import ViewHint from 'ol/ViewHint.js';
import {applyTransform, buffer as bufferExtent, containsExtent, getHeight, getWidth} from 'ol/extent.js';
import {inView} from 'ol/layer/Layer.js';
import {getTransformFromProjections, getUserProjection} from 'ol/proj.js';
import {getWorldParameters} from 'ol/renderer/webgl/worldUtil.js';
import type VectorSource from 'ol/source/Vector.js';
import type {FlatStyleLike} from 'ol/style/flat.js';
import {getUid} from 'ol/util.js';
import {type SymbolEvaluator, buildSymbolEvaluator} from '../render/symbols.js';
import {FADE, HIDDEN, SHOWN, fadeAlpha, fadeFrom} from './shaders.js';
import {worldOf} from '../render/uniforms.js';
import {type AtlasPage, sharedAtlas} from './atlas.js';
import {CandidateSelection, Occupancy} from './declutter.js';
import {KeptLayouts, LabelBuilder, type LabelSet, type LayoutOptions, MODE_DECLUTTER, MODE_NONE, orderByWhole, partBox, reads} from './layout.js';
import {type TextEvaluator, buildTextEvaluator} from './style.js';

const NONE: ReadonlySet<FeatureLike> = new Set();

/** Main-thread milliseconds per frame for laying out labels: first layout, view still, view moving. */
const BUDGET_FIRST = 50;
const BUDGET_STILL = 10;
const BUDGET_MOVING = 4;
/** The strips of the area whose features are collected one after the other. */
const STRIPS = 16;
/** Margin around the view, as a fraction of its larger side, that is laid out too. */
const HEADROOM = 0.25;
/** While the view moves, decluttering that took longer than this runs at most every `RESOLVE_INTERVAL` ms. */
const RESOLVE_SLOW = 3;
const RESOLVE_INTERVAL = 120;

/** Labels of one rendered world copy. */
export interface LabelWorld {
  /** Number of the world copy (0 is the central one). */
  world: number;
  /**
   * The fade per glyph instance (see `SHOWN` in shaders.ts): the shader
   * makes the opacity of it. Glyphs from `dirtyFrom` to before `dirtyTo`
   * changed since the backend uploaded them; the backend sets the two to
   * `Infinity` and 0 when it has.
   */
  opacity: Float32Array;
  dirtyFrom: number;
  dirtyTo: number;
  /** Per label of a set with two directions: whether the second one is shown, and the view rotation that was decided for. */
  second: Uint8Array;
  rotation: number;
  /** Increases when `opacity` changes. */
  version: number;
  /** Per label: its fade (as the glyphs have it) and whether it should be shown. */
  fade: Float32Array;
  target: Uint8Array;
  fading: boolean;
  /** The time (as `u_time`) at which the last fade is over. */
  fadeEnd: number;
  /** Show the next decluttering result at once (nothing to fade from). */
  snap: boolean;
}

/** What a backend draws for one frame. */
export interface LabelFrame {
  set: LabelSet;
  /** The atlas page with the glyphs of the set: an earlier one while labels are laid out for a new one. */
  page: AtlasPage;
  worlds: LabelWorld[];
  worldWidth: number;
  /** The time of the frame, for the fades (seconds, see `SHOWN` in shaders.ts). */
  time: number;
}

/** Numbers of the last layout and decluttering, for benchmarks and debugging. */
export interface LabelStats {
  /** Features whose text style was evaluated. */
  features: number;
  labels: number;
  glyphs: number;
  /** Labels measured; with decluttering only those that can win a place get glyphs. */
  measured: number;
  /** Main-thread milliseconds of the layout, and the frames it was spread over. */
  layout: number;
  frames: number;
  /** Milliseconds of the last decluttering. */
  declutter: number;
}

/** What a layout was made for. */
interface LayoutKey {
  resolution: number;
  rotation: number;
  pixelRatio: number;
  revision: number;
  styleVersion: number;
  variables: string;
  projection: unknown;
  generation: number;
  coverage: number[];
  /** Labels along lines have their glyphs for both directions (see `turns`). */
  twoWay: boolean;
}

function variablesKey(variables: Record<string, any>): string {
  let key = '';
  for (const name in variables) {
    key += name + ':' + String(variables[name]) + ';';
  }
  return key;
}

function viewKey(frameState: FrameState): string {
  const v = frameState.viewState;
  return `${v.center[0]},${v.center[1]},${v.resolution},${v.rotation},${frameState.size[0]},${frameState.size[1]}`;
}

function isMoving(frameState: FrameState): boolean {
  return !!(frameState.viewHints[ViewHint.ANIMATING] || frameState.viewHints[ViewHint.INTERACTING]);
}

const tmp = [0, 0, 0, 0];

export default class GpuText {
  private evaluator: TextEvaluator | null = null;
  private readonly atlas = sharedAtlas();
  private set: LabelSet | null = null;
  private setKey: LayoutKey | null = null;
  /** Finished layout, shown from the start of the next frame. */
  private next: {set: LabelSet; key: LayoutKey; rejected: ReadonlySet<FeatureLike>} | null = null;
  private job: {
    /**
     * A layout is made in steps, each until the frame has had its time (see
     * `stepJob`): the features of the area are collected, strip by strip;
     * then they are measured or laid out by a builder; with decluttering the
     * labels that can win a place are chosen among the measured ones, and
     * those are laid out by a second builder.
     */
    strips: number[][] | null;
    collect: (extent: number[]) => void;
    /** The features so far, and the uid of each. */
    collected: FeatureLike[];
    uids: number[];
    options: LayoutOptions;
    builder: LabelBuilder | null;
    key: LayoutKey;
    /** The builder only measures: the labels that can win a place are laid out after it. */
    measuring: boolean;
    selection: {choice: CandidateSelection; measured: LabelSet} | null;
    features: number;
    measured: number;
    time: number;
    frames: number;
    /** Features whose symbol cannot win a place (see `prepare`). */
    rejected: ReadonlySet<FeatureLike>;
  } | null = null;
  /** Numbers of the last layout and decluttering. */
  stats: LabelStats = {features: 0, labels: 0, glyphs: 0, measured: 0, layout: 0, frames: 0, declutter: 0};
  private worlds: LabelWorld[] = [];
  private worldWidth = 0;
  /** Rotation of the view of the frame in the making. */
  private rotation = 0;
  private zoom = 0;
  /** Tells the symbol of a feature that is placed with the labels (null: none are). */
  private symbolOf: SymbolEvaluator | null = null;
  /** Features whose symbol could not win a place in the laid out area. */
  private rejectedSymbols: ReadonlySet<FeatureLike> = NONE;
  /** The features whose symbol is not drawn; `symbolVersion` increases when it changes. */
  hiddenSymbols: ReadonlySet<FeatureLike> = NONE;
  symbolVersion = 0;
  private styleVersion = 0;
  /** The time of the frame in the making, in seconds since `epoch` (milliseconds of the frame state). */
  private time = 1;
  private epoch = 0;
  /**
   * The view has turned since the layer was first drawn. Until it does,
   * labels along lines are laid out for the direction they are read in
   * only; the first time it does they are laid out again with both, so that
   * they stay upright in every frame from then on (the frames of that one
   * layout show the labels that have to turn around as they were).
   */
  private turns = false;
  /** The layouts of the point labels of the last two layouts (see `KeptLayouts`). */
  private readonly layouts = new KeptLayouts();
  private lastRotation: number | null = null;
  private readonly unlistenAtlas: () => void;
  /** Screen boxes of the shown labels, for hit detection. */
  private hitCache: {view: string; version: number; boxes: Float64Array; labels: Uint32Array} | null = null;
  /** Increases when the shown labels change. */
  private shownVersion = 0;

  constructor(
    style: FlatStyleLike,
    private variables: Record<string, any>,
    /** Declutter group, or null when labels may overlap. */
    public declutter: string | null,
    private readonly requestRender: () => void,
  ) {
    this.unlistenAtlas = this.atlas.onReset(() => this.requestRender());
    this.setStyle(style, variables);
  }

  setStyle(style: FlatStyleLike, variables: Record<string, any>) {
    this.variables = variables;
    this.symbolOf = this.declutter ? buildSymbolEvaluator(style, variables, () => this.zoom) : null;
    // a layer without text still places its symbols
    this.evaluator = buildTextEvaluator(style, variables) ?? (this.symbolOf ? () => {} : null);
    this.hiddenSymbols = NONE;
    this.rejectedSymbols = NONE;
    this.symbolVersion++;
    this.styleVersion++;
  }

  /** Forgets the labels: they are of a source the layer no longer has. */
  clear() {
    this.hiddenSymbols = NONE;
    this.rejectedSymbols = NONE;
    this.symbolVersion++;
    this.job = null;
    this.next = null;
    this.set = null;
    this.setKey = null;
    this.worlds = [];
    this.hitCache = null;
    this.shownVersion++;
  }

  /** A layout is in progress and there are no labels to draw yet. */
  get pending(): boolean {
    return !!this.job && !this.set && !this.next;
  }

  /** Labels are being laid out or are fading. */
  get busy(): boolean {
    return !!this.job || !!this.next || this.worlds.some((w) => w.fading);
  }

  // --- layout --------------------------------------------------------------

  /** Whether a layout made for `have` can be shown for `want` as it is. */
  private fits(have: LayoutKey | null | undefined, hasLine: boolean, want: LayoutKey, moving: boolean): boolean {
    if (
      !have ||
      have.revision !== want.revision ||
      have.styleVersion !== want.styleVersion ||
      have.variables !== want.variables ||
      have.projection !== want.projection ||
      have.pixelRatio !== want.pixelRatio ||
      have.generation !== want.generation ||
      !containsExtent(have.coverage, want.coverage) ||
      // the view turns now: labels along lines need their other direction, also while it moves
      (hasLine && want.twoWay && !have.twoWay)
    ) {
      return false;
    }
    if (moving) {
      // resolution and rotation wait until the view settles: labels follow the map meanwhile
      return true;
    }
    // with decluttering, the labels that can win a place were chosen for the rotation too
    return have.resolution === want.resolution && ((!hasLine && !this.declutter) || have.rotation === want.rotation);
  }

  /**
   * Called for every frame before it is drawn: starts or continues a layout
   * when the labels on hand do not fit the view.
   */
  prepare(frameState: FrameState, source: VectorSource) {
    if (!this.evaluator || !frameState.extent) {
      this.job = null;
      return;
    }
    const moving = isMoving(frameState);
    const viewState = frameState.viewState;
    if (this.lastRotation !== null && this.lastRotation !== viewState.rotation) {
      this.turns = true;
    }
    this.lastRotation = viewState.rotation;
    const want: LayoutKey = {
      resolution: viewState.resolution,
      rotation: viewState.rotation,
      pixelRatio: frameState.pixelRatio,
      revision: source.getRevision(),
      styleVersion: this.styleVersion,
      variables: variablesKey(this.variables),
      projection: viewState.projection,
      generation: this.atlas.generation,
      coverage: frameState.extent,
      twoWay: this.turns,
    };
    const latest = this.next ?? (this.set && this.setKey ? {set: this.set, key: this.setKey} : null);
    if (this.fits(latest?.key, latest?.set.hasLine ?? false, want, moving)) {
      this.job = null;
    } else if (!this.fits(this.job?.key, true, want, moving)) {
      this.job = this.start(frameState, source, want);
    }
    const job = this.job;
    if (!job) {
      return;
    }
    const budget = !this.set && !this.next ? BUDGET_FIRST : moving ? BUDGET_MOVING : BUDGET_STILL;
    const t0 = performance.now();
    const builder = this.stepJob(job, t0 + budget);
    job.time += performance.now() - t0;
    job.frames++;
    if (!builder) {
      frameState.animate = true;
      return;
    }
    this.job = null;
    if (builder.isStale()) {
      frameState.animate = true; // the atlas started over meanwhile: lay out again
      return;
    }
    if (this.atlas.layoutDone(this, builder.use)) {
      // some glyphs did not fit and starting over makes room: lay out again
      frameState.animate = true;
      return;
    }
    const t1 = performance.now();
    const set = builder.finish();
    // what this layout used is kept for the next one; what only the one before it used goes
    this.layouts.next();
    this.next = {set, key: job.key, rejected: job.rejected};
    this.stats = {
      features: job.features,
      labels: set.count,
      glyphs: set.glyphCount,
      measured: job.measured || set.count,
      layout: job.time + performance.now() - t1,
      frames: job.frames,
      declutter: this.stats.declutter,
    };
    this.requestRender();
  }

  /**
   * Works on a layout until `deadline` (`performance.now()`). Returns the
   * builder that has the labels when they are all laid out (or that is
   * stale: the atlas started over), null when there is more to do.
   */
  private stepJob(job: NonNullable<GpuText['job']>, deadline: number): LabelBuilder | null {
    if (job.strips) {
      while (job.strips.length) {
        job.collect(job.strips.pop()!);
        if (job.strips.length && performance.now() >= deadline) {
          return null;
        }
      }
      job.strips = null;
      // a stable order, so labels keep their place between layouts
      const list = sortByUid(job.collected, job.uids);
      job.collected = [];
      job.uids = [];
      job.features = list.length;
      job.builder = new LabelBuilder(list, this.evaluator!, this.atlas, job.options);
      if (performance.now() >= deadline) {
        return null;
      }
    }
    for (;;) {
      const selection = job.selection;
      if (selection) {
        if (!selection.choice.step(deadline)) {
          return null;
        }
        // the labels that can win a place are laid out
        const {measured} = selection;
        const accept = selection.choice.candidates;
        const features = new Set<FeatureLike>();
        for (let i = 0; i < measured.count; i++) {
          if (accept.has(measured.keys[i])) {
            features.add(measured.features[i]);
          }
        }
        // a symbol that cannot win a place anywhere in the laid out area is not drawn
        const rejected = new Set<FeatureLike>();
        for (let i = 0; i < measured.count; i++) {
          if (measured.symbol[i] === 1 && !features.has(measured.features[i])) {
            rejected.add(measured.features[i]);
          }
        }
        job.rejected = rejected;
        job.selection = null;
        job.builder = new LabelBuilder([...features], this.evaluator!, this.atlas, {...job.options, boxesOnly: false, accept});
      }
      const builder = job.builder!;
      if (!builder.run(deadline)) {
        return null;
      }
      if (!job.measuring || builder.isStale()) {
        return builder;
      }
      // all labels are measured: choose the ones that can win a place
      const measured = builder.finish();
      job.measuring = false;
      job.measured = measured.count;
      job.selection = {choice: new CandidateSelection(measured), measured};
      if (performance.now() >= deadline) {
        return null;
      }
    }
  }

  private start(frameState: FrameState, source: VectorSource, want: LayoutKey): NonNullable<GpuText['job']> {
    const t0 = performance.now();
    this.atlas.trim();
    const viewState = frameState.viewState;
    const view = frameState.extent!;
    const margin = HEADROOM * Math.max(getWidth(view), getHeight(view)) + 100 * viewState.resolution;
    const projection = viewState.projection;
    const full = projection.getExtent();
    const coverage = bufferExtent(view, margin, []);
    let extent = coverage.slice();
    const userProjection = getUserProjection();
    const toUser = userProjection ? getTransformFromProjections(projection, userProjection) : null;
    const toView = userProjection ? getTransformFromProjections(userProjection, projection) : null;
    // The features are collected strip by strip of the area (see `stepJob`): a feature
    // that is in two strips is collected once.
    const seen = new Set<FeatureLike>();
    const collected: FeatureLike[] = [];
    const uids: number[] = [];
    const strips: number[][] = [];
    const collect = (e: number[]) => {
      const width = (e[2] - e[0]) / STRIPS;
      for (let i = STRIPS - 1; i >= 0; i--) {
        strips.push([e[0] + i * width, e[1], i === STRIPS - 1 ? e[2] : e[0] + (i + 1) * width, e[3]]);
      }
    };
    if (source.getWrapX() && projection.canWrapX() && full) {
      const width = getWidth(full);
      if (getWidth(extent) >= width) {
        extent = [full[0], extent[1], full[2], extent[3]];
        coverage[0] = -Infinity;
        coverage[2] = Infinity;
        collect(extent);
      } else {
        // the view's part of each world copy, moved to the central world
        const world = Math.floor((extent[0] - full[0]) / width);
        extent = [extent[0] - world * width, extent[1], extent[2] - world * width, extent[3]];
        collect(extent);
        if (extent[2] > full[2]) {
          collect([full[0], extent[1], extent[2] - width, extent[3]]);
          extent = [full[0], extent[1], full[2], extent[3]];
        }
      }
    } else {
      collect(extent);
    }
    const measuring = !!this.declutter;
    // the anchors are 32 bit floats relative to the origin: in the world the features are in
    const originWorld = source.getWrapX() && full ? worldOf(viewState.center[0], projection) : 0;
    const options: LayoutOptions = {
      origin: [viewState.center[0] - (originWorld ? originWorld * getWidth(full) : 0), viewState.center[1]],
      resolution: viewState.resolution,
      rotation: viewState.rotation,
      pixelRatio: frameState.pixelRatio,
      extent,
      toView: toView
        ? (geometry: any) => {
            const clone = geometry.clone();
            clone.applyTransform(toView);
            return clone;
          }
        : undefined,
      boxesOnly: measuring,
      symbol: this.symbolOf,
      twoWay: want.twoWay,
      layouts: this.layouts,
    };
    return {
      strips,
      collect: (e) => {
        source.forEachFeatureInExtent(toUser ? applyTransform(e, toUser) : e, (f) => {
          if (!seen.has(f)) {
            seen.add(f);
            collected.push(f);
            uids.push(Number(getUid(f)));
          }
        });
      },
      collected,
      uids,
      options,
      builder: null,
      key: {...want, coverage},
      measuring,
      selection: null,
      features: 0,
      measured: 0,
      time: performance.now() - t0,
      frames: 0,
      rejected: NONE,
    };
  }

  // --- frame ---------------------------------------------------------------

  /**
   * Start of a frame: shows a finished layout (labels that were visible
   * keep their fade state) and matches the world copies the frame shows.
   */
  begin(layer: unknown, frameState: FrameState) {
    if (!this.epoch) {
      this.epoch = frameState.time - 1000;
    }
    this.time = (frameState.time - this.epoch) / 1000;
    // per world, how visible the labels are: by their key and by what they say and where
    let carried: Map<number, [Map<number, number>, Map<number, number>]> | null = null;
    const next = this.next;
    if (next) {
      this.next = null;
      const previous = this.set;
      carried = new Map();
      if (previous) {
        for (const w of this.worlds) {
          const alphas = new Map<number, number>();
          const same = new Map<number, number>();
          for (let i = 0; i < previous.count; i++) {
            const alpha = fadeAlpha(w.fade[i], this.time);
            if (alpha > 0) {
              alphas.set(previous.keys[i], alpha);
              same.set(previous.content[i], alpha);
            }
          }
          carried.set(w.world, [alphas, same]);
        }
      }
      this.set = next.set;
      this.setKey = next.key;
      this.rejectedSymbols = next.rejected;
      // All fades are written anew for the set: time starts over, so the 32 bit
      // floats of the shader keep telling milliseconds apart.
      this.epoch = frameState.time - 1000;
      this.time = 1;
      this.worlds = [];
      this.shownVersion++;
    }
    const set = this.set;
    if (!set) {
      return;
    }
    this.rotation = frameState.viewState.rotation;
    this.zoom = frameState.viewState.zoom ?? 0;
    const [start, end, worldWidth] = getWorldParameters(frameState, layer);
    this.worldWidth = worldWidth;
    const worlds: LabelWorld[] = [];
    let changed = false;
    for (let world = start; world < Math.max(end, start + 1); world++) {
      let w = this.worlds.find((x) => x.world === world);
      if (!w) {
        changed = true;
        const fade = new Float32Array(set.count).fill(this.declutter ? HIDDEN : SHOWN);
        const from = carried?.get(world);
        if (this.declutter && from) {
          // A label of another feature object that says the same at the same place
          // is the label that was there (a source that loaded its features again).
          const [alphas, same] = from;
          for (let i = 0; i < set.count; i++) {
            const alpha = alphas.get(set.keys[i]) ?? same.get(set.content[i]);
            if (alpha !== undefined) {
              // on its way in, until decluttering says otherwise
              fade[i] = fadeFrom(alpha, this.time, true);
            }
          }
        }
        w = {
          world,
          opacity: new Float32Array(set.glyphCount),
          second: new Uint8Array(set.twoWay ? set.count : 0),
          rotation: this.rotation,
          version: 0,
          dirtyFrom: Infinity,
          dirtyTo: 0,
          fade,
          target: new Uint8Array(set.count).fill(this.declutter ? 0 : 1),
          fading: false,
          fadeEnd: 0,
          // the first labels, and a world copy that scrolls into view, do not fade in
          snap: !from,
        };
        this.writeOpacity(w);
      }
      worlds.push(w);
    }
    if (changed || worlds.length !== this.worlds.length) {
      this.worlds = worlds;
      this.shownVersion++;
    }
  }

  /** Changes when the labels to place change (not when the view does). */
  identity(): string {
    return `${this.set?.id ?? 0}:${this.worlds.map((w) => w.world).join('/')}`;
  }

  /** Writes the fades of all labels to their glyphs. */
  private writeOpacity(w: LabelWorld) {
    const set = this.set!;
    if (set.twoWay) {
      w.rotation = this.rotation;
    }
    for (let i = 0; i < set.count; i++) {
      this.writeLabel(w, i);
    }
  }

  /** Writes the fade of a label to its glyphs: only those are uploaded again. */
  private writeLabel(w: LabelWorld, i: number) {
    const set = this.set!;
    const from = set.glyphStart[i];
    const to = set.glyphEnd[i];
    const fade = w.fade[i];
    if (set.twoWay) {
      // of a label along a line, the glyphs that are upright for this view
      const second = reads(set.along[i * 2], set.along[i * 2 + 1], set.rotation, this.rotation);
      w.second[i] = second ? 1 : 0;
      const mid = set.glyphMid[i];
      for (let g = from; g < to; g++) {
        w.opacity[g] = g < mid === second ? HIDDEN : fade;
      }
    } else {
      w.opacity.fill(fade, from, to);
    }
    if (to > from) {
      w.dirtyFrom = Math.min(w.dirtyFrom, from);
      w.dirtyTo = Math.max(w.dirtyTo, to);
      w.version++;
    }
  }

  /** The view turned: labels along lines that are upside down now show their other glyphs. */
  private turn(w: LabelWorld) {
    const set = this.set!;
    const {along} = set;
    const rotation = this.rotation;
    w.rotation = rotation;
    for (let i = 0; i < set.count; i++) {
      if ((reads(along[i * 2], along[i * 2 + 1], set.rotation, rotation) ? 1 : 0) !== w.second[i]) {
        this.writeLabel(w, i);
      }
    }
  }

  /**
   * Decides which labels are shown in this frame. Called from the top layer
   * down for the layers of a declutter group, which share `occupancy`.
   * Returns the milliseconds it took.
   */
  resolve(frameState: FrameState, occupancy: Occupancy): number {
    const set = this.set;
    if (!set || !this.declutter) {
      return 0;
    }
    const t0 = performance.now();
    const rotation = frameState.viewState.rotation;
    const viewCos = Math.cos(rotation);
    const viewSin = Math.sin(rotation);
    const [width, height] = frameState.size;
    const {order, partStart, partEnd, mode} = set;
    const boxes: number[] = [];
    const was = new Uint8Array(set.count);
    for (const w of this.worlds) {
      const worldOffset = w.world * this.worldWidth;
      const target = w.target;
      for (let i = 0; i < set.count; i++) {
        was[i] = target[i] === 1 || fadeAlpha(w.fade[i], this.time) > 0 ? 1 : 0;
      }
      // labels already shown claim their place first, so labels do not flicker while the view moves
      for (let pass = 1; pass >= 0; pass--) {
        for (let o = 0; o < order.length; o++) {
          const i = order[o];
          if (was[i] !== pass) {
            continue;
          }
          boxes.length = 0;
          let onScreen = false;
          for (let part = partStart[i]; part < partEnd[i]; part++) {
            partBox(set.parts, part, frameState.coordinateToPixelTransform, worldOffset, viewCos, viewSin, tmp);
            if (tmp[2] >= 0 && tmp[0] <= width && tmp[3] >= 0 && tmp[1] <= height) {
              onScreen = true;
            }
            boxes.push(tmp[0], tmp[1], tmp[2], tmp[3]);
          }
          if (!onScreen) {
            // off screen labels take no space; they are placed when they scroll in
            target[i] = 0;
            continue;
          }
          let visible = true;
          if (mode[i] === MODE_DECLUTTER) {
            for (let b = 0; b < boxes.length; b += 4) {
              if (occupancy.collides(boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3])) {
                visible = false;
                break;
              }
            }
          }
          target[i] = visible ? 1 : 0;
          if (visible && mode[i] !== MODE_NONE) {
            for (let b = 0; b < boxes.length; b += 4) {
              occupancy.insert(boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3]);
            }
          }
        }
      }
      // A label that changes sides starts its fade here, from how visible it is now:
      // one number per glyph, and the shader does the rest (see SHOWN in shaders.ts).
      const time = this.time;
      for (let i = 0; i < set.count; i++) {
        const show = target[i] === 1;
        const fade = w.fade[i];
        if (show === fade >= 0) {
          continue; // on its way there already, or there
        }
        if (w.snap) {
          w.fade[i] = show ? SHOWN : HIDDEN;
        } else {
          w.fade[i] = fadeFrom(fadeAlpha(fade, time), time, show);
          w.fadeEnd = time + FADE / 1000;
        }
        this.writeLabel(w, i);
      }
      w.snap = false;
      w.fading = time < w.fadeEnd;
    }
    this.shownVersion++;
    this.updateHiddenSymbols();
    this.stats.declutter = performance.now() - t0;
    return this.stats.declutter;
  }

  /**
   * The features whose symbol is not drawn: it lost its place (in every
   * world on screen) or could not win one in the laid out area.
   */
  private updateHiddenSymbols() {
    const set = this.set;
    let hidden: Set<FeatureLike> | null = null;
    if (set && this.symbolOf) {
      const shown = new Set<FeatureLike>();
      const lost: FeatureLike[] = [];
      for (let i = 0; i < set.count; i++) {
        if (set.symbol[i] !== 1) {
          continue;
        }
        if (this.worlds.some((w) => w.target[i] === 1)) {
          shown.add(set.features[i]);
        } else {
          lost.push(set.features[i]);
        }
      }
      hidden = new Set(this.rejectedSymbols);
      for (const feature of lost) {
        if (!shown.has(feature)) {
          hidden.add(feature);
        }
      }
    }
    const before = this.hiddenSymbols;
    const now: ReadonlySet<FeatureLike> = hidden?.size ? hidden : NONE;
    let same = now.size === before.size;
    if (same && now !== before) {
      for (const feature of now) {
        if (!before.has(feature)) {
          same = false;
          break;
        }
      }
    }
    if (!same) {
      this.hiddenSymbols = now;
      this.symbolVersion++;
    }
  }

  /** The labels to draw for this frame (null: none), with fades advanced to the frame time. */
  frame(frameState: FrameState): LabelFrame | null {
    const set = this.set;
    // a set of an earlier atlas generation is drawn from its own page until the new layout is there
    if (!set || !this.worlds.length) {
      return null;
    }
    for (const w of this.worlds) {
      if (set.twoWay && w.rotation !== this.rotation) {
        this.turn(w);
      }
      // the fades run in the shader: frames are all they need
      w.fading = this.time < w.fadeEnd;
      if (w.fading) {
        frameState.animate = true;
      }
    }
    // labels without glyphs stand for symbols (see render/symbols.ts): they fade as the others, and draw nothing here
    return set.glyphCount ? {set, page: set.page, worlds: this.worlds, worldWidth: this.worldWidth, time: this.time} : null;
  }

  // --- hit detection -------------------------------------------------------

  /** Features whose shown label is within `tolerance` pixels of `pixel`, topmost first. */
  pick(pixel: number[], frameState: FrameState, tolerance: number): FeatureLike[] {
    const set = this.set;
    if (!set || !this.worlds.length) {
      return [];
    }
    const view = viewKey(frameState);
    let cache = this.hitCache;
    if (!cache || cache.view !== view || cache.version !== this.shownVersion) {
      const rotation = frameState.viewState.rotation;
      const viewCos = Math.cos(rotation);
      const viewSin = Math.sin(rotation);
      const boxes: number[] = [];
      const labels: number[] = [];
      for (const w of this.worlds) {
        const worldOffset = w.world * this.worldWidth;
        for (let i = 0; i < set.count; i++) {
          if (!w.target[i]) {
            continue;
          }
          for (let part = set.partStart[i]; part < set.partEnd[i]; part++) {
            partBox(set.parts, part, frameState.coordinateToPixelTransform, worldOffset, viewCos, viewSin, tmp);
            boxes.push(tmp[0], tmp[1], tmp[2], tmp[3]);
            labels.push(i);
          }
        }
      }
      cache = this.hitCache = {view, version: this.shownVersion, boxes: Float64Array.from(boxes), labels: Uint32Array.from(labels)};
    }
    const [x, y] = pixel;
    const {boxes, labels} = cache;
    const found: FeatureLike[] = [];
    // later labels are drawn on top
    for (let k = labels.length - 1; k >= 0; k--) {
      const b = k * 4;
      if (x >= boxes[b] - tolerance && x <= boxes[b + 2] + tolerance && y >= boxes[b + 1] - tolerance && y <= boxes[b + 3] + tolerance) {
        const feature = set.features[labels[k]];
        if (!found.includes(feature)) {
          found.push(feature);
        }
      }
    }
    return found;
  }

  dispose() {
    this.unlistenAtlas();
    this.atlas.forget(this);
    this.job = null;
    this.next = null;
    this.set = null;
    this.worlds = [];
  }
}

/** Sorts features by their uid (the order they were created in). */
function sortByUid(features: FeatureLike[], uids: number[]): FeatureLike[] {
  const n = features.length;
  // ol counts its uids from 1: whole numbers, which need no comparing of pairs
  const whole = new Uint32Array(n);
  let order: Uint32Array | null = null;
  let fits = true;
  for (let i = 0; i < n && fits; i++) {
    whole[i] = uids[i];
    fits = whole[i] === uids[i];
  }
  if (fits) {
    order = orderByWhole(whole, n);
  } else {
    order = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      order[i] = i;
    }
    order.sort((a, b) => uids[a] - uids[b]);
  }
  const sorted = new Array<FeatureLike>(n);
  for (let i = 0; i < n; i++) {
    sorted[i] = features[order[i]];
  }
  return sorted;
}

/** Per map: when decluttering last ran and for what, to pace it while the view moves. */
const pacing = new Map<string, {time: number; cost: number; view: string; labels: string}>();
const resolvedFrames = new WeakSet<FrameState>();

/** A layer whose renderer draws labels with `GpuText`. */
interface LabelLayer {
  hasRenderer?(): boolean;
  getRenderer(): {gpuText?: GpuText | null} | null;
}

/**
 * Prepares the labels of all ol-webgpu layers of a frame, once, before the
 * first of them draws: finished layouts are shown, and layers that
 * declutter claim screen space from the top layer down, sharing it within a
 * declutter group, as ol's Canvas layers do.
 */
export function resolveFrameLabels(frameState: FrameState) {
  if (resolvedFrames.has(frameState)) {
    return;
  }
  resolvedFrames.add(frameState);
  const texts: GpuText[] = [];
  for (const state of frameState.layerStatesArray) {
    const layer = state.layer as unknown as LabelLayer;
    if (!inView(state, frameState.viewState) || !layer.hasRenderer?.()) {
      continue;
    }
    const text = layer.getRenderer()?.gpuText;
    if (text) {
      text.begin(layer, frameState);
      texts.push(text);
    }
  }
  if (!texts.some((t) => t.declutter)) {
    return;
  }
  const mapId = String(frameState.mapId);
  const now = performance.now();
  const pace = pacing.get(mapId);
  const view = viewKey(frameState);
  const labels = texts.map((t) => t.identity()).join(',');
  if (pace && pace.labels === labels) {
    if (pace.view === view) {
      return; // nothing moved and nothing changed
    }
    if (isMoving(frameState) && pace.cost > RESOLVE_SLOW && now - pace.time < RESOLVE_INTERVAL) {
      frameState.animate = true; // due once the interval has passed
      return;
    }
  }
  const groups = new Map<string, Occupancy>();
  let cost = 0;
  for (let i = texts.length - 1; i >= 0; i--) {
    const text = texts[i];
    if (!text.declutter) {
      continue;
    }
    let occupancy = groups.get(text.declutter);
    if (!occupancy) {
      occupancy = new Occupancy();
      groups.set(text.declutter, occupancy);
    }
    cost += text.resolve(frameState, occupancy);
  }
  if (pacing.size > 64) {
    pacing.clear(); // maps come and go: the entries of disposed ones are dropped here
  }
  pacing.set(mapId, {time: now, cost, view, labels});
}
