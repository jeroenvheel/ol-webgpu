/**
 * Stand-in for `ol/layer/Vector.js` in the cases synced from OpenLayers'
 * WebGPU renderer (cases-webgpu): `?layer=ol` is ol's Canvas layer,
 * `webgl2` and `webgpu` the ol-webgpu layers.
 */
import VectorLayer from 'ol/layer/Vector.js';
import WebGL2VectorLayer from '../../src/layer/WebGL2VectorLayer.js';
import WebGPUVectorLayer from '../../src/layer/WebGPUVectorLayer.js';

const which = new URLSearchParams(location.search).get('layer') ?? 'webgl2';
const Base: any = which === 'webgpu' ? WebGPUVectorLayer : WebGL2VectorLayer;

class Layer extends Base {
  constructor(options: any) {
    // `renderer` is how upstream's branch asks ol/layer/Vector for WebGPU
    const {renderer: _renderer, ...rest} = options;
    super(rest);
  }
}

export default (which === 'ol' ? VectorLayer : Layer) as any;
