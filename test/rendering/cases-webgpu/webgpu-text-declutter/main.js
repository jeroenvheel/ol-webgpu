// synced from openlayers webgpu-renderer (5a9c7111c4) test/rendering/cases/webgpu-text-declutter
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import LineString from 'ol/geom/LineString.js';
import Point from 'ol/geom/Point.js';
import VectorLayer from '../../vectorLayer.ts';
import VectorSource from 'ol/source/Vector.js';

if (false) {
  render({
    skip: true,
    message: 'WebGPU is not available',
  });
} else {
  const source = new VectorSource();
  for (let i = 0; i < 8; ++i) {
    source.addFeature(
      new Feature({
        geometry: new Point([-40 + i * 12, 20]),
        name: 'P' + i,
      }),
    );
  }
  source.addFeature(
    new Feature({
      geometry: new Point([0, 45]),
      name: 'Castlegar',
    }),
  );
  source.addFeature(
    new Feature({
      geometry: new LineString([
        [-50, -30],
        [50, -30],
      ]),
      name: 'Castlegar',
    }),
  );

  const extra = new VectorLayer({
    source: new VectorSource({
      features: [
        new Feature({
          geometry: new Point([0, -10]),
          name: 'wrapped WebGPU label',
        }),
      ],
    }),
    declutter: 'group',
    style: {
      'circle-radius': 4,
      'circle-fill-color': '#00aa00',
      'text-value': ['get', 'name'],
      'text-font': '12px sans-serif',
      'text-max-width': 70,
      'text-fill-color': '#060',
    },
  });
  const layer = new VectorLayer({
    source,
    declutter: 'group',
    style: [
      {
        filter: ['==', ['geometry-type'], 'LineString'],
        style: {
          'stroke-color': '#319FD3',
          'stroke-width': 2,
          'text-value': ['get', 'name'],
          'text-font': '12px sans-serif',
          'text-placement': 'line',
          'text-fill-color': '#000',
          'text-stroke-color': '#fff',
          'text-stroke-width': 3,
        },
      },
      {
        else: true,
        style: {
          'circle-radius': 6,
          'circle-fill-color': '#ff9900',
          'text-value': ['get', 'name'],
          'text-font': '12px sans-serif',
          'text-offset-y': -12,
          'text-fill-color': '#000',
          'text-stroke-color': '#fff',
          'text-stroke-width': 3,
        },
      },
    ],
  });

  const map = new Map({
    pixelRatio: 1,
    layers: [layer, extra],
    target: 'map',
    view: new View({
      center: [0, 0],
      resolution: 1,
    }),
  });

  map.on('rendercomplete', function onComplete() {
    map.un('rendercomplete', onComplete);
    render({
      message: 'Overlapping, wrapped, and line labels are decluttered',
      tolerance: 0.02,
    });
  });
}
