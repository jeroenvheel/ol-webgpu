// synced from openlayers webgpu-renderer (5a9c7111c4) test/rendering/cases/webgpu-vector-antimeridian
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import Polygon from 'ol/geom/Polygon.js';
import VectorLayer from '../../vectorLayer.ts';
import {fromLonLat} from 'ol/proj.js';
import VectorSource from 'ol/source/Vector.js';

if (false) {
  render({
    skip: true,
    message: 'WebGPU is not available',
  });
} else {
  // Wide enough to appear in the world either side of the antimeridian. A
  // source that wraps hands such a feature to the renderer once per world, and
  // drawing it twice shows as a darker fill.
  const ring = [];
  for (let lon = -170; lon <= 170; lon += 10) {
    ring.push(fromLonLat([lon, 40]));
  }
  for (let lon = 170; lon >= -170; lon -= 10) {
    ring.push(fromLonLat([lon, -40]));
  }
  ring.push(ring[0]);

  const vector = new VectorLayer({
    source: new VectorSource({
      features: [new Feature(new Polygon([ring]))],
    }),
    style: {
      'fill-color': 'rgba(0, 170, 255, 0.5)',
    },
  });

  const map = new Map({
    layers: [vector],
    target: 'map',
    view: new View({
      center: fromLonLat([180, 0]),
      zoom: 0,
    }),
  });

  map.on('rendercomplete', function onComplete() {
    map.un('rendercomplete', onComplete);
    render({
      // Loose enough for another GPU's edge antialiasing. Filling twice
      // darkens the whole polygon, which is a tenth of the image.
      tolerance: 0.02,
      message: 'A polygon across the antimeridian is filled once, not twice',
    });
  });
}
