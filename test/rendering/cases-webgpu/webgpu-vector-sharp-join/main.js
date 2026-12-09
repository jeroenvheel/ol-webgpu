// synced from openlayers webgpu-renderer (5a9c7111c4) test/rendering/cases/webgpu-vector-sharp-join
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
  const layer = new VectorLayer({
    source: new VectorSource({
      features: [
        new Feature(
          new LineString([
            [171, 188],
            [152, 169],
            [80, 140],
            [185, 131],
          ]),
        ),
        new Feature(
          new LineString([
            [24, 112],
            [80, 140],
          ]),
        ),
      ],
    }),
    style: [
      {
        'z-index': 0,
        'stroke-color': '#d9d9d9',
        'stroke-width': 48,
        'stroke-line-cap': 'butt',
        'stroke-line-join': 'round',
      },
      {
        'z-index': 1,
        'stroke-color': '#1d4ed8',
        'stroke-width': 36,
        'stroke-line-cap': 'butt',
        'stroke-line-join': 'round',
      },
    ],
  });

  const map = new Map({
    pixelRatio: 1,
    layers: [layer],
    target: 'map',
    view: new View({
      center: [128, 150],
      resolution: 1,
    }),
  });

  map.on('rendercomplete', function onComplete() {
    map.un('rendercomplete', onComplete);
    render({
      message:
        'A sharp round join stays inside its casing instead of covering the inner stroke',
    });
  });
}
