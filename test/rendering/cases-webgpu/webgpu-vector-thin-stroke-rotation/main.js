// synced from openlayers webgpu-renderer (5a9c7111c4) test/rendering/cases/webgpu-vector-thin-stroke-rotation
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import LineString from 'ol/geom/LineString.js';
import VectorLayer from '../../vectorLayer.ts';
import VectorSource from 'ol/source/Vector.js';

if (false) {
  render({
    skip: true,
    message: 'WebGPU is not available',
  });
} else {
  const vector = new VectorLayer({
    source: new VectorSource({
      features: [
        new Feature(
          new LineString([
            [-100, 0],
            [100, 0],
          ]),
        ),
      ],
    }),
    style: {
      'stroke-color': '#000',
      'stroke-width': 0.5,
    },
  });

  const map = new Map({
    layers: [vector],
    target: 'map',
    view: new View({
      center: [0, 0],
      resolution: 1,
      rotation: Math.PI / 2,
    }),
  });

  map.on('rendercomplete', function onComplete() {
    map.un('rendercomplete', onComplete);
    render({
      tolerance: 0.01,
      message:
        'A subpixel WebGPU stroke remains visible when the view is rotated',
    });
  });
}
