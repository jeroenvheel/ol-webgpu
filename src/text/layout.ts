/**
 * Label layout: turns the text styles of features into glyph instances for
 * the GPU and into boxes for decluttering and hit detection.
 *
 * Positions follow ol's Canvas text renderer (`createLabel` and the text
 * instructions in ol/render/canvas/Executor.js), so alignment, baseline,
 * offsets, scale, padding and backgrounds land where Canvas puts them.
 * Labels along lines use ol's `drawTextOnPath`; they are laid out for one
 * resolution and are rigid until the next layout.
 */
import type {FeatureLike} from 'ol/Feature.js';
import {asArray} from 'ol/color.js';
import type {Extent} from 'ol/extent.js';
import {containsExtent, intersects} from 'ol/extent.js';
import {clipFlatLineStrings} from 'ol/geom/flat/clip.js';
import {lineStringLength} from 'ol/geom/flat/length.js';
import {lineChunk} from 'ol/geom/flat/linechunk.js';
import {matchingChunk} from 'ol/geom/flat/straightchunk.js';
import {drawTextOnPath, rtlRegEx} from 'ol/geom/flat/textpath.js';
import {measureAndCacheTextWidth, measureTextHeight} from 'ol/render/canvas.js';
import type Text from 'ol/style/Text.js';
import {getUid} from 'ol/util.js';
import {
  type AtlasPage,
  type AtlasUse,
  DROP_BINS,
  type Glyph,
  type GlyphAtlas,
  SUBPIXEL_BINS,
  createAtlasUse,
  graphemes,
  quantizeFont,
  quantizeStrokeWidth,
  segments,
} from './atlas.js';
import type {DeclutterSymbol, SymbolEvaluator} from '../render/symbols.js';
import type {TextEvaluator} from './style.js';
import {JOINING, ZWJ, joinedAdvances, joinsAcross, textOnPath} from './textpath.js';
import {wrapChunks, wrapText} from './wrap.js';

/**
 * Sizes of the attributes of an instance, in shader location order after
 * the quad corner: anchor (2, map units relative to the set's origin),
 * part offset (2, pixels), glyph offset (2), size (2), atlas cell (4,
 * texels), colour (4), angle, rotate with view, and what to draw: the
 * `HALO` or `FILL` channel of the cell, or a `SOLID` rectangle.
 *
 * Instances are drawn in order. A label is its background, then the halos
 * of all its glyphs, then their fills: a halo never covers a letter of its
 * own label, and a label covers the labels drawn before it, as on a Canvas.
 */
export const INSTANCE_ATTRIBUTES = [2, 2, 2, 2, 4, 4, 3];
export const INSTANCE_FLOATS = INSTANCE_ATTRIBUTES.reduce((sum, size) => sum + size, 0);

/** Channels of an atlas cell: the halo in red, the fill in green. */
const HALO = 0;
const FILL = 1;
/** A rectangle of one colour with anti-aliased edges, for backgrounds (no cell). */
const SOLID = 2;

/**
 * Doubles per part: anchor x, y (map units, absolute), part offset x, y
 * (pixels), angle, rotate with view, box min x, min y, max x, max y (pixels,
 * before the angle is applied), cosine and sine of the angle.
 */
export const PART_DOUBLES = 12;

export const MODE_DECLUTTER = 0;
export const MODE_OBSTACLE = 1;
export const MODE_NONE = 2;

const TEXT_ALIGN: Record<string, number> = {
  left: 0,
  center: 0.5,
  right: 1,
  top: 0,
  middle: 0.5,
  hanging: 0.2,
  alphabetic: 0.8,
  ideographic: 0.8,
  bottom: 1,
};

function horizontalAlign(text: string, align: string | undefined): number {
  if (align === 'start') {
    align = rtlRegEx.test(text) ? 'right' : 'left';
  } else if (align === 'end') {
    align = rtlRegEx.test(text) ? 'left' : 'right';
  }
  return TEXT_ALIGN[align ?? 'center'] ?? 0.5;
}

export interface LabelSet {
  id: number;
  /** Map coordinate the instance anchors are relative to. */
  origin: [number, number];
  resolution: number;
  rotation: number;
  /** Atlas generation the glyph cells belong to. */
  generation: number;
  /** The atlas page the glyph cells are on. */
  page: AtlasPage;
  /** Version of the page that has all the cells of the set. */
  atlasVersion: number;
  instances: Float32Array;
  glyphCount: number;
  count: number;
  features: FeatureLike[];
  /** Identity of a label across layouts: feature uid and its index among the feature's labels. */
  keys: Float64Array;
  /**
   * What a label says and where (see `contentKey`): the identity of a label
   * whose feature is another object than before, as after a source loaded
   * its features again.
   */
  content: Float64Array;
  glyphStart: Uint32Array;
  glyphEnd: Uint32Array;
  /**
   * A label along a line that is kept upright has its glyphs twice: from
   * `glyphStart` as it reads for the rotation of the layout, and from
   * `glyphMid` in the other direction, for a view that has turned since
   * (see `reads`). `glyphMid` is `glyphEnd` for all other labels.
   */
  glyphMid: Uint32Array;
  /** Per label x, y: from the end of its text on the line to its start (pixels of the layout, y down); 0, 0 without a second direction. */
  along: Float32Array;
  /** Some labels have their glyphs twice (see `glyphMid`). */
  twoWay: boolean;
  /** Per label: 1 when it stands for the symbol of its feature too (see render/symbols.ts). */
  symbol: Uint8Array;
  partStart: Uint32Array;
  partEnd: Uint32Array;
  mode: Uint8Array;
  parts: Float64Array;
  /** Label indices from the highest declutter priority down. */
  order: Uint32Array;
  /** Some labels follow lines: they depend on the view rotation (keep upright). */
  hasLine: boolean;
}

export interface LayoutOptions {
  origin: [number, number];
  resolution: number;
  rotation: number;
  pixelRatio: number;
  extent: Extent;
  /** Transforms a geometry to the view projection (when a user projection is set). */
  toView?: (geometry: any) => any;
  /** Only measure the labels (parts and boxes), without glyphs: the first pass when decluttering. */
  boxesOnly?: boolean;
  /** Only lay out the labels with these keys: the second pass when decluttering. */
  accept?: Set<number>;
  /** The symbol of a feature that is placed with its labels (see render/symbols.ts). */
  symbol?: SymbolEvaluator | null;
  /**
   * Labels along lines that are kept upright get their glyphs for the other
   * direction too (see `glyphMid`). Half as much again to lay out, and only
   * of use in a view that turns: false leaves them out. Default true.
   */
  twoWay?: boolean;
  /** Where the layouts of point labels are kept between the layouts of the layer (none: each is made anew). */
  layouts?: KeptLayouts;
}

/**
 * Box (CSS pixels, axis aligned) of one part of a label on screen, into `out`.
 * @param transform coordinate to pixel transform of the view
 * @param viewCos cosine of the view rotation
 * @param viewSin sine of the view rotation
 */
export function partBox(parts: Float64Array, part: number, transform: number[], worldOffset: number, viewCos: number, viewSin: number, out: number[]) {
  const at = part * PART_DOUBLES;
  const x = parts[at] + worldOffset;
  const y = parts[at + 1];
  let sx = transform[0] * x + transform[2] * y + transform[4];
  let sy = transform[1] * x + transform[3] * y + transform[5];
  const rotateWithView = parts[at + 5];
  const vc = rotateWithView ? viewCos : 1;
  const vs = rotateWithView ? viewSin : 0;
  sx += vc * parts[at + 2] - vs * parts[at + 3];
  sy += vs * parts[at + 2] + vc * parts[at + 3];
  const x0 = parts[at + 6];
  const y0 = parts[at + 7];
  const x1 = parts[at + 8];
  const y1 = parts[at + 9];
  const angle = parts[at + 4];
  if (angle === 0 && vs === 0) {
    out[0] = sx + x0;
    out[1] = sy + y0;
    out[2] = sx + x1;
    out[3] = sy + y1;
    return;
  }
  const ac = parts[at + 10];
  const as = parts[at + 11];
  // the view's rotation (when rotating with it) after the part's own angle
  const c = vc * ac - vs * as;
  const s = vs * ac + vc * as;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < 4; k++) {
    const lx = k & 1 ? x1 : x0;
    const ly = k & 2 ? y1 : y0;
    const px = sx + c * lx - s * ly;
    const py = sy + s * lx + c * ly;
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  out[0] = minX;
  out[1] = minY;
  out[2] = maxX;
  out[3] = maxY;
}

let nextSetId = 1;

const NONE = [0, 0, 0, 0];

function rgba(colorLike: unknown): number[] | null {
  if (typeof colorLike === 'string' || Array.isArray(colorLike)) {
    try {
      const c = asArray(colorLike as any);
      return [c[0] / 255, c[1] / 255, c[2] / 255, c[3] ?? 1];
    } catch {
      return null;
    }
  }
  return null; // patterns and gradients are not supported for text
}

function isLight(color: number[] | null): boolean {
  return !!color && 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2] > 0.5;
}

interface Chunk {
  text: string;
  font: string;
}

interface Line {
  chunks: Chunk[];
  width: number;
  height: number;
}

/**
 * Lays out the labels of a list of features, a slice at a time so a large
 * source does not block a frame.
 */
export class LabelBuilder {
  private index = 0;
  private instances = new Float32Array(INSTANCE_FLOATS * 1024);
  private glyphCount = 0;
  private readonly labelFeatures: FeatureLike[] = [];
  private readonly keys: number[] = [];
  private readonly content: number[] = [];
  private readonly glyphStart: number[] = [];
  private readonly glyphEnd: number[] = [];
  private readonly glyphMid: number[] = [];
  private readonly along: number[] = [];
  /** Of the label in the making: where its second direction starts (-1: none), and its `along`. */
  private readonly withSymbol: number[] = [];
  /** The symbol of the feature in the making that is placed with its labels, and whether a label took it. */
  private currentSymbol: DeclutterSymbol | null = null;
  private symbolHere: DeclutterSymbol | null = null;
  private symbolPlaced = false;
  private currentMid = -1;
  private currentAlong: [number, number] = [0, 0];
  private twoWay = false;
  private readonly partStart: number[] = [];
  private readonly partEnd: number[] = [];
  private readonly mode: number[] = [];
  private readonly zIndex: number[] = [];
  private readonly uid: number[] = [];
  private parts: number[] = [];
  private hasLine = false;
  private readonly page: AtlasPage;
  /** What this layout takes from the atlas. */
  readonly use: AtlasUse = createAtlasUse();
  private current: FeatureLike | null = null;
  private currentUid = 0;
  private currentIndex = 0;
  private currentKey = 0;
  private readonly boxesOnly: boolean;
  private readonly accept: Set<number> | null;
  private readonly onText = (text: Text, zIndex: number, maxWidth: number) => this.addText(text, zIndex, maxWidth);

  constructor(
    private readonly features: FeatureLike[],
    private readonly evaluator: TextEvaluator,
    private readonly atlas: GlyphAtlas,
    readonly options: LayoutOptions,
  ) {
    this.page = atlas.page;
    this.boxesOnly = !!options.boxesOnly;
    this.accept = options.accept ?? null;
  }

  /** Lays out features until `deadline` (`performance.now()` time); true when all are done. */
  run(deadline: number): boolean {
    const features = this.features;
    const resolution = this.options.resolution;
    this.atlas.use = this.use;
    while (this.index < features.length) {
      const feature = features[this.index++];
      this.current = feature;
      this.currentUid = Number(getUid(feature));
      this.currentIndex = 0;
      this.symbolPlaced = false;
      this.currentSymbol = null;
      try {
        const type = this.options.symbol ? feature.getGeometry()?.getType() : undefined;
        if (type === 'Point' || type === 'MultiPoint') {
          this.currentSymbol = this.options.symbol!(feature, resolution);
        }
        this.evaluator(feature, resolution, this.onText);
        if (this.currentSymbol && !this.symbolPlaced) {
          this.addSymbols(feature);
        }
      } catch (e) {
        // one feature with a bad value must not stop the others
        console.warn('ol-webgpu: text style evaluation failed', e);
      }
      if ((this.index & 31) === 0 && performance.now() >= deadline) {
        break;
      }
    }
    this.atlas.use = null;
    return this.index >= features.length;
  }

  /** Whether the atlas started over while laying out: the cells used so far are gone. */
  isStale(): boolean {
    return this.page !== this.atlas.page;
  }

  finish(): LabelSet {
    const count = this.labelFeatures.length;
    // Labels are drawn in the order of the buffers: by z-index, then as the
    // features come (by age), so a label with a higher z-index is on top.
    const zIndices = this.zIndex;
    let sorted = true;
    for (let i = 1; i < count && sorted; i++) {
      sorted = zIndices[i] >= zIndices[i - 1];
    }
    if (!sorted && !this.boxesOnly) {
      // (labels that are only measured are not drawn: their order in the buffers is of no use)
      this.sortByZIndex();
    }
    const {zIndex, uid} = this;
    // From the highest priority down: by z-index, then by age. Mostly they are in
    // that order already (one z-index, and the features came by age).
    let inOrder = true;
    for (let i = 1; i < count && inOrder; i++) {
      inOrder = zIndex[i] === zIndex[i - 1] && uid[i] >= uid[i - 1];
    }
    let order: Uint32Array | null = null;
    if (inOrder) {
      order = new Uint32Array(count);
      for (let i = 0; i < count; i++) {
        order[i] = i;
      }
    } else {
      // by age within a z-index: mostly the labels are in that order as they are
      let byAge: Uint32Array | null | undefined = undefined;
      for (let i = 1; i < count; i++) {
        if (uid[i] < uid[i - 1]) {
          byAge = orderBy(uid, count);
          break;
        }
      }
      order = byAge === null ? null : orderBy(zIndex, count, true, byAge);
    }
    if (!order) {
      order = new Uint32Array(count);
      for (let i = 0; i < count; i++) {
        order[i] = i;
      }
      order.sort((a, b) => zIndex[b] - zIndex[a] || uid[a] - uid[b] || a - b);
    }
    const o = this.options;
    return {
      id: nextSetId++,
      origin: o.origin,
      resolution: o.resolution,
      rotation: o.rotation,
      generation: this.page.generation,
      page: this.page,
      atlasVersion: this.page.version,
      instances: this.instances.subarray(0, this.glyphCount * INSTANCE_FLOATS),
      glyphCount: this.glyphCount,
      count,
      features: this.labelFeatures,
      keys: new Float64Array(this.keys),
      content: new Float64Array(this.content),
      glyphStart: new Uint32Array(this.glyphStart),
      glyphEnd: new Uint32Array(this.glyphEnd),
      glyphMid: new Uint32Array(this.glyphMid),
      along: new Float32Array(this.along),
      twoWay: this.twoWay,
      symbol: new Uint8Array(this.withSymbol),
      partStart: new Uint32Array(this.partStart),
      partEnd: new Uint32Array(this.partEnd),
      mode: new Uint8Array(this.mode),
      parts: new Float64Array(this.parts),
      order,
      hasLine: this.hasLine,
    };
  }

  /** Reorders the labels, with their instances, by z-index (stable). */
  private sortByZIndex() {
    const count = this.labelFeatures.length;
    const zIndex = this.zIndex;
    let draw = orderBy(zIndex, count);
    if (!draw) {
      draw = new Uint32Array(count);
      for (let i = 0; i < count; i++) {
        draw[i] = i;
      }
      draw.sort((a, b) => zIndex[a] - zIndex[b] || a - b);
    }
    const instances = new Float32Array(this.glyphCount * INSTANCE_FLOATS);
    const take = <T>(values: T[]): T[] => Array.from(draw, (i) => values[i]);
    const glyphStart: number[] = [];
    const glyphEnd: number[] = [];
    const glyphMid: number[] = [];
    const along: number[] = [];
    let at = 0;
    for (const i of draw) {
      const from = this.glyphStart[i];
      const to = this.glyphEnd[i];
      instances.set(this.instances.subarray(from * INSTANCE_FLOATS, to * INSTANCE_FLOATS), at * INSTANCE_FLOATS);
      glyphStart.push(at);
      glyphMid.push(at + this.glyphMid[i] - from);
      along.push(this.along[i * 2], this.along[i * 2 + 1]);
      at += to - from;
      glyphEnd.push(at);
    }
    this.instances = instances;
    replace(this.glyphStart, glyphStart);
    replace(this.glyphEnd, glyphEnd);
    replace(this.glyphMid, glyphMid);
    replace(this.along, along);
    replace(this.withSymbol, take(this.withSymbol));
    replace(this.labelFeatures, take(this.labelFeatures));
    replace(this.keys, take(this.keys));
    replace(this.content, take(this.content));
    replace(this.partStart, take(this.partStart));
    replace(this.partEnd, take(this.partEnd));
    replace(this.mode, take(this.mode));
    replace(this.uid, take(this.uid));
    replace(this.zIndex, take(this.zIndex));
  }

  // --- instances ---------------------------------------------------------

  private instance(
    ax: number,
    ay: number,
    px: number,
    py: number,
    ox: number,
    oy: number,
    w: number,
    h: number,
    tx: number,
    ty: number,
    tw: number,
    th: number,
    color: number[],
    angle: number,
    rotateWithView: number,
    channel: number,
  ) {
    if (this.boxesOnly) {
      return;
    }
    let a = this.instances;
    const at = this.glyphCount * INSTANCE_FLOATS;
    if (at + INSTANCE_FLOATS > a.length) {
      const grown = new Float32Array(a.length * 2);
      grown.set(a);
      a = this.instances = grown;
    }
    const origin = this.options.origin;
    a[at] = ax - origin[0];
    a[at + 1] = ay - origin[1];
    a[at + 2] = px;
    a[at + 3] = py;
    a[at + 4] = ox;
    a[at + 5] = oy;
    a[at + 6] = w;
    a[at + 7] = h;
    a[at + 8] = tx;
    a[at + 9] = ty;
    a[at + 10] = tw;
    a[at + 11] = th;
    a[at + 12] = color[0];
    a[at + 13] = color[1];
    a[at + 14] = color[2];
    a[at + 15] = color[3];
    a[at + 16] = angle;
    a[at + 17] = rotateWithView;
    a[at + 18] = channel;
    this.glyphCount++;
  }

  /** A filled rectangle. */
  private rect(ax: number, ay: number, x: number, y: number, w: number, h: number, color: number[], angle: number, rotateWithView: number) {
    this.instance(ax, ay, 0, 0, x, y, w, h, 0, 0, 0, 0, color, angle, rotateWithView, SOLID);
  }

  /**
   * The next label of the current feature: gives it its key (the same in
   * both passes) and tells whether it is to be laid out.
   */
  private take(): boolean {
    this.currentKey = this.currentUid * 4096 + (this.currentIndex++ & 4095);
    return !this.accept || this.accept.has(this.currentKey);
  }

  private beginLabel(mode: number, zIndex: number, value: string | string[], x: number, y: number) {
    this.labelFeatures.push(this.current!);
    this.keys.push(this.currentKey);
    this.content.push(contentKey(value, x, y));
    this.withSymbol.push(0);
    this.currentMid = -1;
    this.currentAlong[0] = this.currentAlong[1] = 0;
    this.glyphStart.push(this.glyphCount);
    this.partStart.push(this.parts.length / PART_DOUBLES);
    this.mode.push(mode);
    this.zIndex.push(zIndex);
    this.uid.push(this.currentUid);
  }

  private endLabel() {
    this.glyphEnd.push(this.glyphCount);
    this.glyphMid.push(this.currentMid < 0 ? this.glyphCount : this.currentMid);
    this.along.push(this.currentAlong[0], this.currentAlong[1]);
    this.partEnd.push(this.parts.length / PART_DOUBLES);
  }

  // --- text --------------------------------------------------------------

  private addText(text: Text, zIndex: number, maxWidth = 0) {
    let value = text.getText();
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) {
      return;
    }
    const fillStyle = text.getFill();
    const strokeStyle = text.getStroke();
    const fill = fillStyle ? rgba(fillStyle.getColor()) : null;
    const stroke = strokeStyle ? rgba(strokeStyle.getColor()) : null;
    if (!fill && !stroke) {
      return;
    }
    let geometry = this.current!.getGeometry() as any;
    if (!geometry) {
      return;
    }
    if (this.options.toView) {
      geometry = this.options.toView(geometry);
    }
    const strokeWidth = stroke ? quantizeStrokeWidth(strokeStyle!.getWidth() ?? 1) : 0;
    const declutterMode = text.getDeclutterMode();
    const mode = declutterMode === 'obstacle' ? MODE_OBSTACLE : declutterMode === 'none' ? MODE_NONE : MODE_DECLUTTER;
    const type: string = geometry.getType();
    const font = quantizeFont(text.getFont() || '10px sans-serif');
    const onLine = text.getPlacement() === 'line' && (type === 'LineString' || type === 'MultiLineString' || type === 'Polygon' || type === 'MultiPolygon');
    if (maxWidth > 0 && !onLine) {
      // `text-max-width` is of the label as it is drawn (see wrap.ts)
      const scaleX = Math.abs((text.getScaleArray() as number[] | undefined)?.[0] ?? 1) || 1;
      if (typeof value === 'string') {
        const metrics = this.atlas.metrics(font);
        value = wrapText(value, maxWidth / scaleX, (piece) => metrics.advance(piece));
      } else {
        // parts with fonts of their own
        value = wrapChunks(value, maxWidth / scaleX, (piece, own) => this.atlas.metrics(own ? quantizeFont(own) : font).advance(piece));
      }
    }
    const style = {
      value,
      font,
      fill: fill ?? NONE,
      stroke: stroke ?? NONE,
      lightFill: isLight(fill),
      lightHalo: isLight(stroke),
      strokeWidth,
      scale: (text.getScaleArray() as number[]) ?? [1, 1],
      mode,
      zIndex,
    };
    if (onLine) {
      this.addLineLabels(text, geometry, type, style);
    } else {
      this.addPointLabels(text, geometry, type, style);
    }
  }

  /** The box of a symbol as a part of the label in the making: the label stands for the symbol too. */
  private symbolPart(symbol: DeclutterSymbol, x: number, y: number) {
    // Parts have y down. The shader turns a symbol, and where it is, around its point:
    // clockwise by its rotation, and by that of the view when it turns with it.
    const cos = Math.cos(symbol.rotation);
    const sin = Math.sin(symbol.rotation);
    const withView = symbol.rotateWithView ? 1 : 0;
    const {halfWidth, halfHeight} = symbol;
    if (symbol.round) {
      // a circle or a shape takes the same space however it is turned: only its place turns
      const cx = cos * symbol.x + sin * symbol.y;
      const cy = sin * symbol.x - cos * symbol.y;
      this.parts.push(x, y, cx, cy, 0, withView, -halfWidth, -halfHeight, halfWidth, halfHeight, 1, 0);
    } else {
      // an icon: the box around it as it is turned (see `partBox`)
      this.parts.push(x, y, 0, 0, symbol.rotation, withView, symbol.x - halfWidth, -symbol.y - halfHeight, symbol.x + halfWidth, -symbol.y + halfHeight, cos, sin);
    }
    this.withSymbol[this.withSymbol.length - 1] = 1;
    this.symbolPlaced = true;
  }

  /** The symbols of a feature without a label at its points: each is a label without glyphs. */
  private addSymbols(feature: FeatureLike) {
    const symbol = this.currentSymbol!;
    const o = this.options;
    let geometry: any = feature.getGeometry();
    if (o.toView && geometry) {
      geometry = o.toView(geometry);
    }
    const flat: number[] = geometry.getFlatCoordinates();
    const stride: number = geometry.getStride?.() ?? 2;
    const [minX, minY, maxX, maxY] = o.extent;
    for (let i = 0; i + 1 < flat.length; i += stride) {
      const x = flat[i];
      const y = flat[i + 1];
      if (x < minX || x > maxX || y < minY || y > maxY || !this.take()) {
        continue;
      }
      this.beginLabel(symbol.obstacle ? MODE_OBSTACLE : MODE_DECLUTTER, 0, '', x, y);
      this.symbolPart(symbol, x, y);
      this.endLabel();
    }
  }

  private addPointLabels(text: Text, geometry: any, type: string, style: TextValues) {
    this.symbolHere = type === 'Point' || type === 'MultiPoint' ? this.currentSymbol : null;
    let flat: number[];
    let stride = geometry.getStride?.() ?? 2;
    let widths: number[] | null = null;
    const overflow = text.getOverflow();
    const resolution = this.options.resolution;
    switch (type) {
      case 'Point':
      case 'MultiPoint':
        flat = geometry.getFlatCoordinates();
        break;
      case 'LineString':
        flat = geometry.getFlatMidpoint();
        break;
      case 'Circle':
        flat = geometry.getCenter();
        break;
      case 'MultiLineString':
        flat = geometry.getFlatMidpoints();
        stride = 2;
        break;
      case 'Polygon':
        flat = geometry.getFlatInteriorPoint();
        if (!overflow) {
          widths = [flat[2] / resolution];
        }
        stride = 3;
        break;
      case 'MultiPolygon': {
        const points: number[] = geometry.getFlatInteriorPoints();
        flat = [];
        widths = overflow ? null : [];
        for (let i = 0; i < points.length; i += 3) {
          flat.push(points[i], points[i + 1]);
          widths?.push(points[i + 2] / resolution);
        }
        stride = 2;
        break;
      }
      default:
        return;
    }
    if (!flat.length) {
      return;
    }
    const layout = this.pointLayout(text, style);
    if (!layout) {
      return;
    }
    const extent = this.options.extent;
    for (let i = 0, n = 0; i < flat.length; i += stride, n++) {
      const x = flat[i];
      const y = flat[i + 1];
      if (x < extent[0] || x > extent[2] || y < extent[1] || y > extent[3]) {
        continue;
      }
      if (widths && widths[n] < Math.abs(layout.labelWidth)) {
        continue;
      }
      this.emitPointLabel(layout, x, y, style);
    }
  }

  /**
   * Glyph quads and box of a point label, relative to its anchor.
   *
   * Only the anchor of a label is not in its layout, so the layout is kept
   * (see `KeptLayouts`): the next layout of the layer, after the view moved,
   * and any other label of it that says the same in the same style take it
   * as it is. Laying a label out is most of what a layout costs (some 10 of
   * 13 microseconds a label).
   */
  private pointLayout(text: Text, style: TextValues): PointLayout | null {
    const layouts = this.options.layouts;
    if (!layouts) {
      return this.makePointLayout(text, style, []);
    }
    const value = style.value;
    const padding = text.getPadding();
    const backgroundFill = text.getBackgroundFill();
    const backgroundStroke = text.getBackgroundStroke();
    const key =
      (this.boxesOnly ? 'b' : 'g') +
      this.options.pixelRatio +
      KEY +
      style.font +
      KEY +
      style.strokeWidth +
      KEY +
      style.scale[0] +
      KEY +
      style.scale[1] +
      KEY +
      (style.lightFill ? 1 : 0) +
      (style.lightHalo ? 1 : 0) +
      (text.getRotateWithView() ? 1 : 0) +
      KEY +
      (text.getTextAlign() ?? '') +
      KEY +
      (text.getJustify() ?? '') +
      KEY +
      (text.getTextBaseline() ?? '') +
      KEY +
      (text.getOffsetX() || 0) +
      KEY +
      (text.getOffsetY() || 0) +
      KEY +
      (text.getRotation() || 0) +
      KEY +
      (padding ? padding.join() : '') +
      KEY +
      (backgroundFill ? String(backgroundFill.getColor()) : '') +
      KEY +
      (backgroundStroke ? String(backgroundStroke.getColor()) + '/' + (backgroundStroke.getWidth() ?? 1) : '') +
      KEY +
      (Array.isArray(value) ? value.join(KEY) : value);
    const kept = layouts.get(this.page, key);
    if (kept) {
      // its cells are in use by this layout too (see `Face.glyph`)
      const use = this.use;
      for (const g of kept.glyphs) {
        if (g.used !== use.id) {
          g.used = use.id;
          use.area += (g.w + 1) * (g.h + 1);
        }
      }
      return kept.layout;
    }
    const taken: Glyph[] = [];
    const layout = this.makePointLayout(text, style, taken);
    if (layout) {
      layouts.set(key, {layout, glyphs: taken});
    }
    return layout;
  }

  /** @param taken gets the cells the layout has glyphs in */
  private makePointLayout(text: Text, style: TextValues, taken: Glyph[]): PointLayout | null {
    const atlas = this.atlas;
    const value = style.value;
    // chunks as ol: text, font, text, font, ... with '\n' between lines
    const raw: string[] = Array.isArray(value)
      ? value
      : String(value)
          .split('\n')
          .flatMap((line, i) => (i > 0 ? ['\n', '', line, ''] : [line, '']));
    const lines: Line[] = [{chunks: [], width: 0, height: 0}];
    for (let i = 0; i < raw.length; i += 2) {
      const chunkText = raw[i];
      if (chunkText === '\n') {
        lines.push({chunks: [], width: 0, height: 0});
        continue;
      }
      const font = raw[i + 1] ? quantizeFont(raw[i + 1]) : style.font;
      const width = atlas.metrics(font).advance(chunkText);
      const height = measureTextHeight(font);
      const line = lines[lines.length - 1];
      line.chunks.push({text: chunkText, font});
      line.width += width;
      line.height = Math.max(line.height, height);
    }
    let width = 0;
    let height = 0;
    for (const line of lines) {
      width = Math.max(width, line.width);
      height += line.height;
    }
    const first = raw[0] ?? '';
    const s = style.strokeWidth;
    const [sx, sy] = style.scale;
    const alignText = horizontalAlign(first, text.getTextAlign());
    const justify = text.getJustify();
    const align = justify ? (TEXT_ALIGN[justify] ?? alignText) : alignText;
    const baseline = TEXT_ALIGN[text.getTextBaseline() ?? 'middle'] ?? 0.5;
    const round = (v: number) => (v < 0 ? Math.floor(v) : Math.ceil(v));
    // the label image of ol's Canvas renderer, 2 pixels wider than the text
    // sized in device pixels, as the canvas of the label image is
    const pixelRatio = this.options.pixelRatio;
    const labelWidth = round((width + s + 2) * sx * pixelRatio) / pixelRatio;
    const labelHeight = round((height + s) * sy * pixelRatio) / pixelRatio;
    const anchorX = alignText * (labelWidth - 2 * sx) + 2 * (0.5 - alignText) * s;
    const anchorY = baseline * labelHeight + 2 * (0.5 - baseline) * s;
    // top left corner of the label image, from the anchor
    const bx = -anchorX + (text.getOffsetX() || 0);
    const by = -anchorY + (text.getOffsetY() || 0);
    const rotation = text.getRotation() || 0;
    const raster = rasterScale(pixelRatio, sx, sy);
    // Glyphs are placed like Canvas places them in its label image: on a
    // whole device pixel down, and at a fraction of a pixel along the line,
    // with a cell drawn for that fraction. This needs cells at the size on
    // screen, so not for mirrored or stretched text.
    const exact = sx === sy && sx > 0 && raster === pixelRatio * sx;
    // An upright label image has its corner on a whole device pixel (done
    // in the shader, as it depends on the view).
    const snap = exact && rotation === 0;
    const device = pixelRatio * sx;
    const cornerX = snap ? 0 : bx;
    const cornerY = snap ? 0 : by;
    const quads: number[] = [];
    let lineOffset = 0;
    for (const line of this.boxesOnly ? [] : lines) {
      let pen = s / 2 + align * (width - line.width);
      const cy = 0.5 * (s + line.height) + lineOffset;
      // the line centre in device pixels: a whole row, and the rest for the cell
      const row = Math.floor(cy * device + 0.5 / DROP_BINS);
      const drop = Math.max(0, Math.round((cy * device - row) * DROP_BINS));
      for (const chunk of line.chunks) {
        const segs = segments(chunk.text);
        const metrics = atlas.metrics(chunk.font);
        const face = atlas.face(chunk.font, s, raster, style.lightFill, style.lightHalo);
        for (let k = 0; k < segs.length; k++) {
          if (exact) {
            const x = pen * device;
            let whole = Math.floor(x);
            let bin = Math.round((x - whole) * SUBPIXEL_BINS);
            if (bin === SUBPIXEL_BINS) {
              whole++;
              bin = 0;
            }
            const g = face.glyph(segs[k], bin, drop);
            if (g.w > 0) {
              taken.push(g);
              quads.push(cornerX + (whole - g.leftTexels) / pixelRatio, cornerY + (row - g.topTexels) / pixelRatio, g.w / pixelRatio, g.h / pixelRatio, g.x, g.y, g.w, g.h);
            }
          } else {
            const g = face.glyph(segs[k]);
            if (g.w > 0) {
              taken.push(g);
              quads.push(bx + (pen + g.left) * sx, by + (cy + g.top) * sy, g.width * sx, g.height * sy, g.x, g.y, g.w, g.h);
            }
          }
          pen += metrics.advance(segs[k]) + (k + 1 < segs.length ? metrics.kerning(segs[k], segs[k + 1]) : 0);
        }
      }
      lineOffset += line.height;
    }
    const padding = text.getPadding() ?? [0, 0, 0, 0];
    const x0 = Math.min(bx, bx + labelWidth) - padding[3];
    const x1 = Math.max(bx, bx + labelWidth) + padding[1];
    const y0 = Math.min(by, by + labelHeight) - padding[0];
    const y1 = Math.max(by, by + labelHeight) + padding[2];
    const backgroundFill = text.getBackgroundFill();
    const backgroundStroke = text.getBackgroundStroke();
    return {
      quads,
      corner: snap ? [bx, by] : [0, 0],
      box: [x0, y0, x1, y1],
      labelWidth,
      rotation,
      rotateWithView: text.getRotateWithView() ? 1 : 0,
      background: backgroundFill ? rgba(backgroundFill.getColor()) : null,
      backgroundStroke: backgroundStroke ? rgba(backgroundStroke.getColor()) : null,
      backgroundStrokeWidth: backgroundStroke ? (backgroundStroke.getWidth() ?? 1) : 0,
    };
  }

  private emitPointLabel(layout: PointLayout, x: number, y: number, style: TextValues) {
    if (!this.take()) {
      return;
    }
    const {quads, box, rotation, rotateWithView, corner} = layout;
    this.beginLabel(style.mode, style.zIndex, style.value, x, y);
    const [x0, y0, x1, y1] = box;
    if (layout.background) {
      this.rect(x, y, x0, y0, x1 - x0, y1 - y0, layout.background, rotation, rotateWithView);
    }
    if (layout.backgroundStroke && layout.backgroundStrokeWidth > 0) {
      const w = layout.backgroundStrokeWidth;
      const c = layout.backgroundStroke;
      this.rect(x, y, x0 - w / 2, y0 - w / 2, x1 - x0 + w, w, c, rotation, rotateWithView);
      this.rect(x, y, x0 - w / 2, y1 - w / 2, x1 - x0 + w, w, c, rotation, rotateWithView);
      this.rect(x, y, x0 - w / 2, y0 + w / 2, w, y1 - y0 - w, c, rotation, rotateWithView);
      this.rect(x, y, x1 - w / 2, y0 + w / 2, w, y1 - y0 - w, c, rotation, rotateWithView);
    }
    // all halos of the label, then all fills
    for (let channel = HALO; channel <= FILL; channel++) {
      const color = channel === HALO ? style.stroke : style.fill;
      if (color[3] <= 0 || (channel === HALO && style.strokeWidth <= 0)) {
        continue;
      }
      for (let i = 0; i < quads.length; i += 8) {
        this.instance(x, y, corner[0], corner[1], quads[i], quads[i + 1], quads[i + 2], quads[i + 3], quads[i + 4], quads[i + 5], quads[i + 6], quads[i + 7], color, rotation, rotateWithView, channel);
      }
    }
    this.parts.push(x, y, 0, 0, rotation, rotateWithView, x0, y0, x1, y1, Math.cos(rotation), Math.sin(rotation));
    if (this.symbolHere) {
      this.symbolPart(this.symbolHere, x, y);
    }
    this.endLabel();
  }

  private addLineLabels(text: Text, geometry: any, type: string, style: TextValues) {
    const o = this.options;
    const geometryExtent = geometry.getExtent();
    if (!intersects(o.extent, geometryExtent)) {
      return;
    }
    let flat: number[] = geometry.getFlatCoordinates();
    let stride: number = geometry.getStride();
    let ends: number[];
    if (type === 'LineString') {
      ends = [flat.length];
    } else if (type === 'MultiLineString') {
      ends = geometry.getEnds();
    } else if (type === 'Polygon') {
      ends = geometry.getEnds().slice(0, 1);
    } else {
      ends = (geometry.getEndss() as number[][]).map((e) => e[0]);
    }
    const textAlign = text.getTextAlign();
    if (textAlign === undefined && (type === 'LineString' || type === 'MultiLineString') && !containsExtent(o.extent, geometryExtent)) {
      // as ol: anchor the label within the laid out area, not along the whole line
      const clipped = clipFlatLineStrings(flat, ends, stride, o.extent);
      flat = clipped.flatCoordinates;
      ends = clipped.ends;
      stride = 2;
      if (!ends.length) {
        return;
      }
    }
    const value = style.value;
    const plain = (Array.isArray(value) ? value.filter((_v, i) => i % 2 === 0).join('') : String(value)).replace(/\n/g, ' ');
    const repeat = text.getRepeat();
    const align = repeat ? undefined : textAlign;
    const maxAngle = text.getMaxAngle() ?? Math.PI / 4;
    const resolution = o.resolution;
    let offset = 0;
    for (const end of ends) {
      const chunks = repeat ? lineChunk(repeat * resolution, flat, offset, end, stride) : [stride === 2 ? flat.slice(offset, end) : strip(flat, offset, end, stride)];
      for (const chunk of chunks) {
        let begin = 0;
        let chunkEnd = chunk.length;
        if (align === undefined) {
          const range = matchingChunk(maxAngle, chunk, 0, chunk.length, 2);
          begin = range[0];
          chunkEnd = range[1];
        }
        if (chunkEnd - begin >= 4) {
          this.emitLineLabel(text, chunk, begin, chunkEnd, plain, style, maxAngle);
        }
      }
      offset = end;
    }
  }

  /** The graphemes of a text whose letters join, with their widths inside the text at a scale, and the sum of those. */
  private joining(font: string, text: string, scale: number): {segments: string[]; advances: Float64Array; length: number} {
    const key = `${scale}|${font}|${text}`;
    let j = joiningCache.get(key);
    if (!j) {
      const segments = graphemes(text);
      const advances = joinedAdvances(segments, (t) => this.atlas.measure(font, t).width).map((a) => a * scale);
      j = {segments, advances, length: advances.reduce((sum, a) => sum + a, 0)};
      if (joiningCache.size > 2000) {
        joiningCache.clear();
      }
      joiningCache.set(key, j);
    }
    return j;
  }

  private emitLineLabel(text: Text, path: number[], begin: number, end: number, plain: string, style: TextValues, maxAngle: number) {
    const o = this.options;
    const atlas = this.atlas;
    const resolution = o.resolution;
    const [ox, oy] = o.origin;
    // pixels at the layout resolution, y down, not rotated
    const pixels: number[] = new Array(end - begin);
    for (let i = begin, k = 0; i < end; i += 2, k += 2) {
      pixels[k] = (path[i] - ox) / resolution;
      pixels[k + 1] = -(path[i + 1] - oy) / resolution;
    }
    const font = style.font;
    const sx = Math.abs(style.scale[0]);
    const sy = style.scale[1];
    const pathLength = lineStringLength(pixels, 0, pixels.length, 2);
    const cache = (this.atlas.widthCaches[font] ??= {});
    // letters that join get the width they have inside the word (see textpath.ts)
    const joining = JOINING.test(plain) ? this.joining(font, plain, sx) : null;
    const textLength = joining ? joining.length : sx * measureAndCacheTextWidth(font, plain, cache);
    if (!text.getOverflow() && textLength > pathLength) {
      return;
    }
    const startM = (pathLength - textLength) * horizontalAlign(plain, text.getTextAlign());
    const keepUpright = text.getKeepUpright() ?? true;
    const onPath = (rotation: number, upright: boolean): any[][] | null =>
      joining
        ? textOnPath(pixels, joining.segments, joining.advances, startM, maxAngle, rotation, upright)
        : drawTextOnPath(pixels, 0, pixels.length, 2, plain, startM, maxAngle, sx, measureAndCacheTextWidth, font, cache, rotation, upright);
    const parts = onPath(o.rotation, keepUpright);
    if (!parts || !parts.length || !this.take()) {
      return;
    }
    // The other direction, for when the view has turned so far that this one is
    // upside down: half a turn further ol decides the other way.
    const turned = keepUpright && !this.boxesOnly && o.twoWay !== false ? onPath(o.rotation + Math.PI, true) : null;
    this.hasLine = true;
    const s = style.strokeWidth;
    const height = measureTextHeight(font);
    const baseline = TEXT_ALIGN[text.getTextBaseline() ?? 'middle'] ?? 0.5;
    const offsetX = text.getOffsetX() || 0;
    const cy = (0.5 - baseline) * height * sy + (text.getOffsetY() || 0);
    const raster = rasterScale(o.pixelRatio, sx, sy);
    const middle = parts[parts.length >> 1];
    const mx = middle[0] as number;
    const my = middle[1] as number;
    const ax = ox + mx * resolution;
    const ay = oy - my * resolution;
    const metrics = atlas.metrics(font);
    const face = atlas.face(font, s, raster, style.lightFill, style.lightHalo);
    // a line label is where its line starts: its own place depends on the view
    this.beginLabel(style.mode, style.zIndex, plain, path[begin], path[begin + 1]);
    for (const way of turned?.length ? [parts, turned] : [parts]) {
      if (way === turned) {
        this.currentMid = this.glyphCount;
        this.twoWay = true;
        const from = pointAlong(pixels, startM);
        const to = pointAlong(pixels, startM + textLength);
        this.currentAlong[0] = from[0] - to[0];
        this.currentAlong[1] = from[1] - to[1];
      }
      // per glyph: part offset x, y, offset x, y, size w, h, atlas cell x, y, w, h, angle
      const glyphs: number[] = [];
      const texts = this.boxesOnly ? null : joinChunks(way.map((part) => part[4] as string), plain);
      for (let p = 0; p < way.length; p++) {
        const part = way[p];
        const px = (part[0] as number) - mx;
        const py = (part[1] as number) - my;
        const half = part[2] as number;
        const angle = part[3] as number;
        const segs = texts ? segments(texts[p]) : [];
        let pen = 0;
        if (texts && texts[p] !== part[4]) {
          // A chunk of a word that goes on around a bend ends where its stretch of the
          // line does: at the side of the rest of the word (right to left, so its start
          // is at its right).
          const j = atlas.joined(font, texts[p]);
          const spare = 2 * half - (j.cutRight - j.cutLeft) * sx;
          if (j.cutRight !== Infinity) {
            pen = (j.lead && j.trail ? spare / 2 : j.lead ? spare : 0) / sx;
          }
        }
        for (let k = 0; k < segs.length; k++) {
          const g = face.glyph(segs[k]);
          if (g.w > 0) {
            glyphs.push(px, py, -half + offsetX + (pen + g.left) * sx, cy + g.top * sy, g.width * sx, g.height * sy, g.x, g.y, g.w, g.h, angle);
          }
          pen += metrics.advance(segs[k]) + (k + 1 < segs.length ? metrics.kerning(segs[k], segs[k + 1]) : 0);
        }
        if (way === parts) {
          // the boxes for decluttering and hits are those of the direction of the layout
          const h = (Math.abs(height * sy) + s) / 2;
          this.parts.push(ax, ay, px, py, angle, 1, -half + offsetX - s / 2, cy - h, half + offsetX + s / 2, cy + h, Math.cos(angle), Math.sin(angle));
        }
      }
      // all halos of the label, then all fills
      for (let channel = HALO; channel <= FILL; channel++) {
        const color = channel === HALO ? style.stroke : style.fill;
        if (color[3] <= 0 || (channel === HALO && s <= 0)) {
          continue;
        }
        for (let i = 0; i < glyphs.length; i += 11) {
          this.instance(ax, ay, glyphs[i], glyphs[i + 1], glyphs[i + 2], glyphs[i + 3], glyphs[i + 4], glyphs[i + 5], glyphs[i + 6], glyphs[i + 7], glyphs[i + 8], glyphs[i + 9], color, glyphs[i + 10], 1, channel);
        }
      }
    }
    this.endLabel();
  }
}

/** The most places `orderBy` puts in order. */
const PLACES = 2 ** 21;

/**
 * The places 0 to `count` - 1 in the order of their `values`: rising, or
 * falling; places with the same value in the order of `within`, or as they
 * are. Without a function per pair, which is what a sort of some hundred
 * thousand places spends its time on: each value becomes its rank among the
 * different values, with the place behind it in one number, and those are
 * sorted as numbers.
 * @return null for more than `PLACES` places, or values that are not numbers
 */
export function orderBy(values: ArrayLike<number>, count: number, falling = false, within?: Uint32Array): Uint32Array | null {
  if (count > PLACES) {
    return null;
  }
  const different = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const value = values[i];
    if (value !== value) {
      return null;
    }
    different[i] = value;
  }
  different.sort();
  let m = 0;
  for (let i = 0; i < count; i++) {
    if (m === 0 || different[i] !== different[m - 1]) {
      different[m++] = different[i];
    }
  }
  const ranks = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const value = values[i];
    let low = 0;
    let high = m - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (different[middle] < value) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    ranks[i] = falling ? m - 1 - low : low;
  }
  return orderByWhole(ranks, count, within);
}

/**
 * The same for whole numbers from 0 to 2^32 - 1, rising: counted per 16
 * bits and put in their places, twice, which is a few passes over the
 * numbers whatever their order.
 */
export function orderByWhole(values: Uint32Array, count: number, within?: Uint32Array): Uint32Array {
  let from = new Uint32Array(count);
  let highest = 0;
  for (let i = 0; i < count; i++) {
    from[i] = within ? within[i] : i;
    highest = Math.max(highest, values[i]);
  }
  let to = new Uint32Array(count);
  const starts = new Uint32Array(65537);
  for (let shift = 0; shift < 32; shift += 16) {
    if (shift && highest < 65536) {
      break;
    }
    starts.fill(0);
    for (let i = 0; i < count; i++) {
      starts[((values[from[i]] >>> shift) & 0xffff) + 1]++;
    }
    for (let b = 0; b < 65536; b++) {
      starts[b + 1] += starts[b];
    }
    for (let i = 0; i < count; i++) {
      const place = from[i];
      to[starts[(values[place] >>> shift) & 0xffff]++] = place;
    }
    [from, to] = [to, from];
  }
  return from;
}

/**
 * The chunks of a text along a line (one per stretch of the line, in the
 * order of the line: that of the text or the other way around), for
 * drawing each on its own. Where the text was cut between two letters that
 * join (Arabic, Syriac), both chunks get a zero width joiner there as a
 * mark: the atlas draws such a chunk with the form its letters have in the
 * whole word (see `GlyphAtlas.draw`). An Arabic word that goes around a bend
 * would otherwise fall apart into isolated forms.
 */
export function joinChunks(chunks: string[], text: string): string[] {
  if (chunks.length < 2 || !JOINING.test(text)) {
    return chunks;
  }
  const joined = chunks.join('');
  const forward = joined === text;
  if (!forward && chunks.slice().reverse().join('') !== text) {
    return chunks;
  }
  const out = chunks.slice();
  const n = chunks.length;
  for (let k = 0; k + 1 < n; k++) {
    // in the order of the text
    const a = forward ? k : n - 1 - k;
    const b = forward ? k + 1 : n - 2 - k;
    if (joinsAcross(chunks[a], chunks[b])) {
      out[a] = out[a] + ZWJ;
      out[b] = ZWJ + out[b];
    }
  }
  return out;
}

const joiningCache = new Map<string, {segments: string[]; advances: Float64Array; length: number}>();

/** The point at `m` along a path of x, y pairs. */
function pointAlong(path: number[], m: number): [number, number] {
  let x = path[0];
  let y = path[1];
  for (let i = 2; i < path.length; i += 2) {
    const length = Math.hypot(path[i] - x, path[i + 1] - y);
    if (m <= length || i + 2 >= path.length) {
      const t = length > 0 ? m / length : 0;
      return [x + (path[i] - x) * t, y + (path[i + 1] - y) * t];
    }
    m -= length;
    x = path[i];
    y = path[i + 1];
  }
  return [x, y];
}

/**
 * Whether a label along a line is read from its second set of glyphs for a
 * view rotation: when ol's `drawTextOnPath` would turn it around for that
 * rotation but did not for the rotation of the layout, or the other way.
 * @param x `along` of the label
 */
export function reads(x: number, y: number, layoutRotation: number, rotation: number): boolean {
  if (x === 0 && y === 0) {
    return false;
  }
  const reversed = (r: number) => Math.cos(r) * x - Math.sin(r) * y > 0;
  return reversed(rotation) !== reversed(layoutRotation);
}

const keyDoubles = new Float64Array(2);
const keyWords = new Uint32Array(keyDoubles.buffer);

/**
 * A number for the text of a label and its place on the map (53 bits of a
 * hash: two labels with the same number are the same label, in practice).
 */
export function contentKey(value: string | string[], x: number, y: number): number {
  // FNV-1a, twice with other parameters
  let a = 0x811c9dc5;
  let b = 0x01000193;
  const mix = (n: number) => {
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ n, 0x85ebca6b) ^ (b >>> 13);
  };
  const parts = typeof value === 'string' ? [value] : value;
  for (let p = 0; p < parts.length; p++) {
    const text = String(parts[p]);
    for (let i = 0; i < text.length; i++) {
      mix(text.charCodeAt(i));
    }
    mix(0x10000);
  }
  keyDoubles[0] = x;
  keyDoubles[1] = y;
  for (let i = 0; i < 4; i++) {
    mix(keyWords[i]);
  }
  return (a >>> 0) * 0x200000 + (b >>> 11);
}

interface TextValues {
  value: string | string[];
  font: string;
  fill: number[];
  stroke: number[];
  /** Whether the colours are light: the glyph masks are drawn accordingly (see atlas.ts). */
  lightFill: boolean;
  lightHalo: boolean;
  strokeWidth: number;
  scale: number[];
  mode: number;
  zIndex: number;
}

/** Between the parts of the key of a kept layout: a character no text or font has. */
const KEY = '\u0001';
/** A layout of a point label that is kept, with the cells of the atlas it has glyphs in. */
interface KeptLayout {
  layout: PointLayout;
  glyphs: Glyph[];
}

/**
 * The layouts of the point labels of a layer, kept from one layout of the
 * layer to the next: those the last layout used, and those the one before
 * it did. What neither used is gone, so labels that are no longer in view,
 * or texts that changed, do not add up. They are of one page of the atlas:
 * with another page (the atlas started over) they start over too.
 */
export class KeptLayouts {
  private page: AtlasPage | null = null;
  private now = new Map<string, KeptLayout>();
  private before = new Map<string, KeptLayout>();

  /** A layout of the layer starts. */
  next() {
    this.before = this.now;
    this.now = new Map();
  }

  /** @internal */
  get(page: AtlasPage, key: string): KeptLayout | undefined {
    if (page !== this.page) {
      this.page = page;
      this.now = new Map();
      this.before = new Map();
      return undefined;
    }
    let kept = this.now.get(key);
    if (!kept) {
      kept = this.before.get(key);
      if (kept) {
        this.now.set(key, kept);
      }
    }
    return kept;
  }

  /** @internal */
  set(key: string, kept: KeptLayout) {
    this.now.set(key, kept);
  }

  /** How many layouts are kept (for tests). */
  get size(): number {
    return this.now.size;
  }
}

interface PointLayout {
  /** Per glyph: offset x, y, size w, h, atlas cell x, y, w, h. */
  quads: number[];
  /** What the glyph offsets are relative to: the label image's corner when it is snapped to a pixel, else the anchor. */
  corner: number[];
  box: [number, number, number, number];
  labelWidth: number;
  rotation: number;
  rotateWithView: number;
  background: number[] | null;
  backgroundStroke: number[] | null;
  backgroundStrokeWidth: number;
}

/** Texels per CSS pixel of the font size for a glyph cell: scaled text is drawn at its size on screen. */
function rasterScale(pixelRatio: number, sx: number, sy: number): number {
  const scale = Math.max(Math.abs(sx), Math.abs(sy), 0.25);
  // in steps, so a scale that varies per feature does not fill the atlas
  return pixelRatio * Math.min(8, Math.ceil(scale * 20 - 1e-9) / 20);
}

function replace<T>(target: T[], values: T[]) {
  for (let i = 0; i < values.length; i++) {
    target[i] = values[i];
  }
}

function strip(flat: number[], offset: number, end: number, stride: number): number[] {
  const out: number[] = [];
  for (let i = offset; i < end; i += stride) {
    out.push(flat[i], flat[i + 1]);
  }
  return out;
}

