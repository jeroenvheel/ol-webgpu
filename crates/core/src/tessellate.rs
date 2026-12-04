//! Buffer generation from OpenLayers render instructions.
//!
//! Faithful port of the loops in `ol/worker/webgl.js` and the helpers in
//! `ol/render/webgl/bufferUtil.js` (ol 10.11). Input and output layouts are
//! identical, so buffers produced here can be drawn by the same shaders.
//! All arithmetic is done in f64 (like JS) and rounded to f32 on output
//! (like `Float32Array.from`).

use crate::instructions::{self, LINE_VERTEX_SIZE};
use std::f64::consts::PI;

/// Same constant as `LINESTRING_ANGLE_COSINE_CUTOFF` in bufferUtil.js.
pub const LINESTRING_ANGLE_COSINE_CUTOFF: f64 = 0.985;

/// The quad shared by all instanced primitives (points, line segments).
pub const QUAD_INDICES: [u32; 6] = [0, 1, 3, 1, 2, 3];
pub const QUAD_VERTICES: [f32; 8] = [-1.0, -1.0, 1.0, -1.0, 1.0, 1.0, -1.0, 1.0];

/// Number of base (non-custom) floats per line segment instance.
pub const LINE_SEGMENT_BASE_SIZE: usize = 11;

#[derive(Default, Debug, Clone)]
pub struct Buffers {
    pub indices: Vec<u32>,
    pub vertices: Vec<f32>,
    pub instances: Vec<f32>,
}

impl Buffers {
    pub fn clear(&mut self) {
        self.indices.clear();
        self.vertices.clear();
        self.instances.clear();
    }

    fn set_quad(&mut self) {
        self.indices.extend_from_slice(&QUAD_INDICES);
        self.vertices.extend_from_slice(&QUAD_VERTICES);
    }
}

/// 2D affine transform in OpenLayers layout `[a, b, c, d, e, f]`.
pub type Transform = [f64; 6];

#[inline(always)]
fn apply(t: &Transform, x: f64, y: f64) -> (f64, f64) {
    (t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5])
}

/// Port of `angleBetween` from `ol/coordinate.js`.
#[inline]
pub fn angle_between(p0: (f64, f64), pa: (f64, f64), pb: (f64, f64)) -> f64 {
    let len_a = ((pa.0 - p0.0) * (pa.0 - p0.0) + (pa.1 - p0.1) * (pa.1 - p0.1)).sqrt();
    let tan_a = ((pa.0 - p0.0) / len_a, (pa.1 - p0.1) / len_a);
    let ortho_a = (-tan_a.1, tan_a.0);
    let len_b = ((pb.0 - p0.0) * (pb.0 - p0.0) + (pb.1 - p0.1) * (pb.1 - p0.1)).sqrt();
    let tan_b = ((pb.0 - p0.0) / len_b, (pb.1 - p0.1) / len_b);

    let mut angle = if len_a == 0.0 || len_b == 0.0 {
        0.0
    } else {
        (tan_b.0 * tan_a.0 + tan_b.1 * tan_a.1).clamp(-1.0, 1.0).acos()
    };
    // JS: Math.max(angle, 0.00001); NaN propagates in JS, keep the same behaviour
    if !(angle >= 0.00001) && !angle.is_nan() {
        angle = 0.00001;
    }
    let is_clockwise = tan_b.0 * ortho_a.0 + tan_b.1 * ortho_a.1 > 0.0;
    if !is_clockwise { PI * 2.0 - angle } else { angle }
}

/// Point instances: `[x, y, custom...]` per point. The instruction layout is
/// identical, so this is a straight copy (kept for API symmetry).
pub fn build_points(instructions: &[f32], custom_size: usize, out: &mut Buffers) {
    out.clear();
    out.set_quad();
    let stride = 2 + custom_size;
    let count = instructions.len() / stride;
    out.instances.extend_from_slice(&instructions[..count * stride]);
}

/// Line segment instances, see `writeLineSegmentToBuffers`.
/// Layout per instance: `p0.x, p0.y, m0, p1.x, p1.y, m1, angle0, angle1,
/// distanceLow, distanceHigh, angleTangentSum, custom...`.
///
/// `to_world` is the inverse of the transform used to create the instructions.
pub fn build_lines(instructions: &[f32], custom_size: usize, to_world: &Transform, out: &mut Buffers) {
    out.clear();
    out.set_quad();

    const PER_VERTEX: usize = LINE_VERTEX_SIZE;

    // first pass: count segments to allocate once
    let segments: usize = instructions::lines(instructions, custom_size)
        .map(|line| (line.vertices.len() / PER_VERTEX).saturating_sub(1))
        .sum();
    out.instances.reserve(segments * (LINE_SEGMENT_BASE_SIZE + custom_size));

    let max_precision = 2f64.powi(24);
    for line in instructions::lines(instructions, custom_size) {
        let vertices = line.vertices;
        let instr = |i: usize| vertices[i] as f64;
        let vc = vertices.len() / PER_VERTEX;
        let i = 0usize;
        let first = i;
        let is_loop = vc >= 2 && {
            let last = i + (vc - 1) * PER_VERTEX;
            vertices[first] == vertices[last] && vertices[first + 1] == vertices[last + 1]
        };
        let last = if vc >= 1 { i + (vc - 1) * PER_VERTEX } else { i };

        let mut current_length = 0.0f64;
        let mut tangent_sum = 0.0f64;

        for k in 0..vc.saturating_sub(1) {
            let before = if k > 0 {
                Some(i + (k - 1) * PER_VERTEX)
            } else if is_loop {
                Some(last - PER_VERTEX)
            } else {
                None
            };
            let after = if k + 2 < vc {
                Some(i + (k + 2) * PER_VERTEX)
            } else if is_loop {
                Some(first + PER_VERTEX)
            } else {
                None
            };
            let s = i + k * PER_VERTEX;
            let e = i + (k + 1) * PER_VERTEX;

            let p0 = (instr(s), instr(s + 1));
            let p1 = (instr(e), instr(e + 1));
            let m0 = vertices[s + 2];
            let m1 = vertices[e + 2];
            let p0w = apply(to_world, p0.0, p0.1);
            let p1w = apply(to_world, p1.0, p1.1);

            let mut angle0 = -1.0f64;
            let mut angle1 = -1.0f64;
            let mut new_sum = tangent_sum;

            if let Some(b) = before {
                let pbw = apply(to_world, instr(b), instr(b + 1));
                angle0 = angle_between(p0w, p1w, pbw);
                if angle0.cos() <= LINESTRING_ANGLE_COSINE_CUTOFF {
                    new_sum += ((angle0 - PI) / 2.0).tan();
                }
            }
            if let Some(a) = after {
                let paw = apply(to_world, instr(a), instr(a + 1));
                angle1 = angle_between(p1w, p0w, paw);
                if angle1.cos() <= LINESTRING_ANGLE_COSINE_CUTOFF {
                    new_sum += ((PI - angle1) / 2.0).tan();
                }
            }

            let distance_low = current_length % max_precision;
            let distance_high = (current_length / max_precision).floor() * max_precision;

            out.instances.extend_from_slice(&[
                p0.0 as f32,
                p0.1 as f32,
                m0,
                p1.0 as f32,
                p1.1 as f32,
                m1,
                angle0 as f32,
                angle1 as f32,
                distance_low as f32,
                distance_high as f32,
                tangent_sum as f32,
            ]);
            out.instances.extend_from_slice(line.custom);

            let dx = p1w.0 - p0w.0;
            let dy = p1w.1 - p0w.1;
            current_length += (dx * dx + dy * dy).sqrt();
            tangent_sum = new_sum;
        }
    }
}

#[inline(always)]
fn squared_distance(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.0 - b.0) * (a.0 - b.0) + (a.1 - b.1) * (a.1 - b.1)
}

/// The squared distance of `p` to the segment from `a` to `b`.
#[inline(always)]
fn squared_segment_distance(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    if length == 0.0 {
        return squared_distance(p, a);
    }
    let t = (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length).clamp(0.0, 1.0);
    squared_distance(p, (a.0 + t * dx, a.1 + t * dy))
}

/// Scratch memory of `simplify_lines`, kept from line to line.
#[derive(Default)]
struct Simplifier {
    world: Vec<(f64, f64)>,
    keep: Vec<bool>,
    stack: Vec<(usize, usize)>,
}

impl Simplifier {
    /// Douglas-Peucker between two vertices that are kept: marks the vertices
    /// in between that are further than the tolerance from the line so far.
    fn between(&mut self, first: usize, last: usize, tolerance_sq: f64) {
        self.stack.clear();
        self.stack.push((first, last));
        while let Some((first, last)) = self.stack.pop() {
            let (a, b) = (self.world[first], self.world[last]);
            let (mut far, mut most) = (first, 0.0f64);
            for i in first + 1..last {
                let d = squared_segment_distance(self.world[i], a, b);
                if d > most {
                    most = d;
                    far = i;
                }
            }
            if most > tolerance_sq {
                self.keep[far] = true;
                if far - first > 1 {
                    self.stack.push((first, far));
                }
                if last - far > 1 {
                    self.stack.push((far, last));
                }
            }
        }
    }
}

/// The line instructions with fewer vertices, for drawing at a resolution at
/// which the vertices left out do not show: no vertex of a line is further
/// than the tolerance from the line that is left (Douglas-Peucker, as ol's
/// Canvas renderer simplifies). The first and the last vertex of a line stay.
/// A ring (a line that ends where it starts) keeps three corners at least,
/// so a polygon smaller than the tolerance is still drawn as something with
/// a stroke around it.
///
/// `to_world` is the inverse of the transform used to create the
/// instructions, and `tolerance_sq` the squared tolerance in its units: the
/// instructions are scaled differently along x and y.
/// Returns the number of segments of the lines written to `out`.
pub fn simplify_lines(instructions: &[f32], custom_size: usize, to_world: &Transform, tolerance_sq: f64, out: &mut Vec<f32>) -> usize {
    const PER_VERTEX: usize = LINE_VERTEX_SIZE;
    out.clear();
    let mut s = Simplifier::default();
    let mut segments = 0usize;
    for line in instructions::lines(instructions, custom_size) {
        let v = line.vertices;
        let n = v.len() / PER_VERTEX;
        out.extend_from_slice(line.custom);
        if n <= 2 {
            out.push(n as f32);
            out.extend_from_slice(v);
            segments += n.saturating_sub(1);
            continue;
        }
        s.world.clear();
        s.world.extend(v.chunks_exact(PER_VERTEX).map(|c| apply(to_world, c[0] as f64, c[1] as f64)));
        s.keep.clear();
        s.keep.resize(n, false);
        s.keep[0] = true;
        s.keep[n - 1] = true;
        let last = (n - 1) * PER_VERTEX;
        if n >= 4 && v[0] == v[last] && v[1] == v[last + 1] {
            // a ring: from its start to the vertex furthest from it, and back
            let (mut far, mut most) = (0usize, 0.0f64);
            for i in 1..n - 1 {
                let d = squared_distance(s.world[i], s.world[0]);
                if d > most {
                    most = d;
                    far = i;
                }
            }
            if far > 0 {
                s.keep[far] = true;
                s.between(0, far, tolerance_sq);
                s.between(far, n - 1, tolerance_sq);
                if s.keep.iter().filter(|k| **k).count() == 3 {
                    // there and back is a line: the vertex furthest from it makes it a triangle
                    let (a, b) = (s.world[0], s.world[far]);
                    let (mut third, mut most) = (0usize, 0.0f64);
                    for i in 1..n - 1 {
                        let d = squared_segment_distance(s.world[i], a, b);
                        if d > most {
                            most = d;
                            third = i;
                        }
                    }
                    if third > 0 {
                        s.keep[third] = true;
                    }
                }
            }
        } else {
            s.between(0, n - 1, tolerance_sq);
        }
        let kept = s.keep.iter().filter(|k| **k).count();
        out.push(kept as f32);
        for (i, vertex) in v.chunks_exact(PER_VERTEX).enumerate() {
            if s.keep[i] {
                out.extend_from_slice(vertex);
            }
        }
        segments += kept - 1;
    }
    segments
}

/// Polygon triangles, see `writePolygonTrianglesToBuffers`.
/// Vertex layout: `x, y, custom...`; indices are u32.
pub fn build_polygons(
    instructions: &[f32],
    custom_size: usize,
    earcut: &mut earcut::Earcut<f64>,
    out: &mut Buffers,
) {
    out.clear();
    let attrs_per_vertex = 2 + custom_size;
    let mut coords: Vec<[f64; 2]> = Vec::new();
    let mut holes: Vec<u32> = Vec::new();
    let mut triangles: Vec<u32> = Vec::new();

    // first pass: count vertices to allocate once (a polygon of v vertices
    // and h holes has at most v + 2h - 2 triangles)
    let (mut vertices, mut triangles_max) = (0usize, 0usize);
    for polygon in instructions::polygons(instructions, custom_size) {
        let count = polygon.coords.len() / 2;
        vertices += count;
        triangles_max += count + 2 * polygon.ring_counts.len().saturating_sub(1);
    }
    out.vertices.reserve(vertices * attrs_per_vertex);
    out.indices.reserve(triangles_max * 3);

    for polygon in instructions::polygons(instructions, custom_size) {
        holes.clear();
        let mut vertices_count = 0usize;
        for (r, count) in polygon.ring_counts.iter().enumerate() {
            vertices_count += *count as usize;
            if r + 1 < polygon.ring_counts.len() {
                holes.push(vertices_count as u32);
            }
        }
        coords.clear();
        coords.extend(polygon.coords.chunks_exact(2).map(|c| [c[0] as f64, c[1] as f64]));

        let base = (out.vertices.len() / attrs_per_vertex) as u32;
        earcut.earcut_slice(&coords, &holes, &mut triangles);
        out.indices.extend(triangles.iter().map(|t| t + base));

        for c in polygon.coords.chunks_exact(2) {
            out.vertices.push(c[0]);
            out.vertices.push(c[1]);
            out.vertices.extend_from_slice(polygon.custom);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDENTITY: Transform = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

    #[test]
    fn points_copy_instances() {
        let instr = [1.0, 2.0, 9.0, 3.0, 4.0, 8.0];
        let mut out = Buffers::default();
        build_points(&instr, 1, &mut out);
        assert_eq!(out.indices, QUAD_INDICES);
        assert_eq!(out.vertices, QUAD_VERTICES);
        assert_eq!(out.instances, instr);
    }

    #[test]
    fn line_open_has_caps_and_lengths() {
        // custom attr 7, 3 vertices: (0,0) (10,0) (10,10), measures 0
        let instr = [7.0, 3.0, 0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 10.0, 10.0, 0.0];
        let mut out = Buffers::default();
        build_lines(&instr, 1, &IDENTITY, &mut out);
        let stride = LINE_SEGMENT_BASE_SIZE + 1;
        assert_eq!(out.instances.len(), 2 * stride);
        let s0 = &out.instances[0..stride];
        let s1 = &out.instances[stride..2 * stride];
        assert_eq!(s0[6], -1.0); // cap at start
        assert!(s0[7] > 0.0); // join at end
        assert!(s1[6] > 0.0);
        assert_eq!(s1[7], -1.0); // cap at end
        assert_eq!(s1[8], 10.0); // distanceLow = length of first segment
        assert_eq!(s0[11], 7.0);
        assert_eq!(s1[11], 7.0);
    }

    #[test]
    fn line_loop_has_no_caps() {
        let instr = [
            4.0, 0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 10.0, 10.0, 0.0, 0.0, 0.0, 0.0,
        ];
        let mut out = Buffers::default();
        build_lines(&instr, 0, &IDENTITY, &mut out);
        let stride = LINE_SEGMENT_BASE_SIZE;
        for s in out.instances.chunks_exact(stride) {
            assert!(s[6] > 0.0 && s[7] > 0.0);
        }
    }

    #[test]
    fn simplify_leaves_out_what_is_within_the_tolerance() {
        // custom 7; (0,0) (5,0.1) (10,0) (10,10): the second vertex is 0.1 off the line
        let instr = [7.0, 4.0, 0.0, 0.0, 1.0, 5.0, 0.1, 2.0, 10.0, 0.0, 3.0, 10.0, 10.0, 4.0];
        let mut out = Vec::new();
        assert_eq!(simplify_lines(&instr, 1, &IDENTITY, 0.25, &mut out), 2);
        assert_eq!(out, vec![7.0, 3.0, 0.0, 0.0, 1.0, 10.0, 0.0, 3.0, 10.0, 10.0, 4.0]);
        // with a smaller tolerance it stays, and a line of two vertices is copied
        assert_eq!(simplify_lines(&instr, 1, &IDENTITY, 0.001, &mut out), 3);
        assert_eq!(out, instr);
        let two = [1.0, 2.0, 2.0, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0];
        assert_eq!(simplify_lines(&two, 2, &IDENTITY, 100.0, &mut out), 1);
        assert_eq!(out, two);
    }

    #[test]
    fn simplify_measures_in_world_units() {
        // the instructions are 10 times smaller along y than the world is
        let to_world: Transform = [1.0, 0.0, 0.0, 10.0, 0.0, 0.0];
        let instr = [3.0, 0.0, 0.0, 0.0, 5.0, 0.1, 0.0, 10.0, 0.0, 0.0];
        let mut out = Vec::new();
        // 0.1 is 1 in the world: kept with a tolerance of 0.5, left out with 2
        assert_eq!(simplify_lines(&instr, 0, &to_world, 0.25, &mut out), 2);
        assert_eq!(simplify_lines(&instr, 0, &to_world, 4.0, &mut out), 1);
    }

    #[test]
    fn simplify_keeps_a_small_ring_as_a_triangle() {
        // a square of 0.2 with a vertex on one side, and a tolerance of 10
        let instr = [
            6.0, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 0.2, 0.0, 0.0, 0.2, 0.2, 0.0, 0.0, 0.2, 0.0, 0.0, 0.0, 0.0,
        ];
        let mut out = Vec::new();
        assert_eq!(simplify_lines(&instr, 0, &IDENTITY, 100.0, &mut out), 3);
        assert_eq!(out[0], 4.0);
        // it still ends where it starts
        assert_eq!((out[1], out[2]), (out[10], out[11]));
        // the corner opposite the start, and one beside it
        assert_eq!((out[7], out[8]), (0.2, 0.2));
        let mut buffers = Buffers::default();
        build_lines(&out, 0, &IDENTITY, &mut buffers);
        assert_eq!(buffers.instances.len(), 3 * LINE_SEGMENT_BASE_SIZE);
        // a ring of one place stays one place
        let dot = [4.0, 1.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 0.0];
        assert_eq!(simplify_lines(&dot, 0, &IDENTITY, 1.0, &mut out), 1);
    }

    #[test]
    fn simplify_stops_at_malformed_input() {
        let mut out = Vec::new();
        // an empty line, then one that says it has more vertices than there are
        assert_eq!(simplify_lines(&[0.0, 1000.0, 1.0], 0, &IDENTITY, 1.0, &mut out), 0);
        assert_eq!(out, vec![0.0]);
        // a vertex that is not a number is left out, the ends stay
        let nan = [3.0, 0.0, 0.0, 0.0, f32::NAN, 5.0, 0.0, 10.0, 0.0, 0.0];
        assert_eq!(simplify_lines(&nan, 0, &IDENTITY, 1.0, &mut out), 1);
    }

    #[test]
    fn polygon_with_hole() {
        // square 0..10 with a hole 2..8, custom attr 5
        let instr = [
            5.0, 2.0, 4.0, 4.0, //
            0.0, 0.0, 10.0, 0.0, 10.0, 10.0, 0.0, 10.0, //
            2.0, 2.0, 2.0, 8.0, 8.0, 8.0, 8.0, 2.0,
        ];
        let mut ec = earcut::Earcut::new();
        let mut out = Buffers::default();
        build_polygons(&instr, 1, &mut ec, &mut out);
        assert_eq!(out.vertices.len(), 8 * 3);
        assert_eq!(out.indices.len(), 8 * 3); // 8 triangles
        let area: f64 = out
            .indices
            .chunks_exact(3)
            .map(|t| {
                let p = |k: u32| {
                    let o = k as usize * 3;
                    (out.vertices[o] as f64, out.vertices[o + 1] as f64)
                };
                let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
                ((b.0 - a.0) * (c.1 - a.1) - (c.0 - a.0) * (b.1 - a.1)).abs() / 2.0
            })
            .sum();
        assert!((area - 64.0).abs() < 1e-9);
    }

    #[test]
    fn malformed_input_does_not_panic() {
        let mut out = Buffers::default();
        build_lines(&[0.0, 1000.0, 1.0], 0, &IDENTITY, &mut out);
        let mut ec = earcut::Earcut::new();
        build_polygons(&[3.0, 100.0, 1.0], 0, &mut ec, &mut out);
    }
}
