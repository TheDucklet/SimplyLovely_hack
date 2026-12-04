const createLiveMap = (() => {
  const boundsMargin = 0.15;
  const minimumZoom = 9;
  const maximumZoom = 17;
  const mutedOpacity = 0.15;
  const usualOpacity = 0.81;
  const endpointOpacity = 0.92;
  const loadTimeoutMs = 15_000;
  const cellLayer = 'geostart-cells';
  const competitorLayer = 'geostart-competitors';
  const boundaryLayer = 'geostart-boundary';
  const selectionLayer = 'geostart-selection';
  const sourceNames = { osm: 'OpenStreetMap', mos_ru: 'data.mos.ru' };
  const paybackColors = [6, 5, 3, 2, 0];
  const keyboardPan = 60;
  const directions = {
    ArrowLeft: [-keyboardPan, 0],
    ArrowRight: [keyboardPan, 0],
    ArrowUp: [0, -keyboardPan],
    ArrowDown: [0, keyboardPan],
  };

  const collection = (features = []) => ({ type: 'FeatureCollection', features });
  const feature = (type, coordinates, properties = {}) => ({
    type: 'Feature',
    geometry: { type, coordinates },
    properties,
  });
  const point = (location) => feature('Point', [location.lon, location.lat]);

  function loadScript(path) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = path;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Не удалось загрузить библиотеку карты.'));
      document.head.append(script);
    });
  }

  async function loadJson(path) {
    const response = await fetch(path, { signal: AbortSignal.timeout(loadTimeoutMs) });
    if (!response.ok) throw new Error('Не удалось загрузить подложку карты.');
    return response.json();
  }

  function waitForMap(map) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => finish(new Error('Подложка карты не загрузилась за 15 секунд.')),
        loadTimeoutMs,
      );
      const ready = () => finish();
      const failed = ({ error }) =>
        finish(error ?? new Error('Не удалось открыть подложку карты.'));
      function finish(error) {
        clearTimeout(timer);
        map.off('load', ready);
        map.off('error', failed);
        if (error) reject(error);
        else resolve();
      }
      map.once('load', ready);
      map.once('error', failed);
    });
  }

  function addLayers(map) {
    const label = map.getStyle().layers.find(({ type }) => type === 'symbol')?.id;
    for (const id of [cellLayer, boundaryLayer, competitorLayer, selectionLayer]) {
      map.addSource(id, { type: 'geojson', data: collection() });
    }
    map.addLayer({ id: cellLayer, type: 'fill', source: cellLayer }, label);
    map.addLayer(
      {
        id: boundaryLayer,
        type: 'line',
        source: boundaryLayer,
        paint: { 'line-color': '#8592a7', 'line-width': 1.4, 'line-dasharray': [3, 3] },
      },
      label,
    );
    map.addLayer(
      {
        id: competitorLayer,
        type: 'circle',
        source: competitorLayer,
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': 4,
          'circle-color': '#263861',
          'circle-stroke-width': 1,
          'circle-stroke-color': '#ffffff',
        },
      },
      label,
    );
    map.addLayer({
      id: selectionLayer,
      type: 'circle',
      source: selectionLayer,
      paint: {
        'circle-radius': 7,
        'circle-color': '#3a6ce4',
        'circle-stroke-width': 3,
        'circle-stroke-color': '#ffffff',
      },
    });
  }

  function makeCells(items) {
    return collection(
      items
        .filter((cell) => cell.populated)
        .map((cell) => {
          const coordinates = window.h3.cellToBoundary(cell.h3, true);
          const subdued = cell.profit_p50 < 0 || cell.payback_months_p50 == null;
          return feature('Polygon', [coordinates], { ...cell, subdued });
        }),
    );
  }

  function colorFor(metric, max, palette) {
    if (metric === 'payback') {
      const payback = ['coalesce', ['get', 'payback_months_p50'], 0];
      const colors = paybackColors.map((index) => palette.ramp[index]);
      return [
        'case',
        ['==', ['get', 'payback_months_p50'], null],
        palette.noPaybackColor,
        ['step', payback, colors[0], 13, colors[1], 25, colors[2], 37, colors[3], 49, colors[4]],
      ];
    }
    const field = ['get', metric === 'profit' ? 'profit_p50' : 'revenue_p50'];
    const colors = palette.ramp.flatMap((color, index, ramp) =>
      index ? [(max * index) / ramp.length, color] : [color],
    );
    const scale = max > 0 ? ['step', field, ...colors] : palette.ramp[0];
    return metric === 'profit' ? ['case', ['<', field, 0], palette.lossColor, scale] : scale;
  }

  function competitorCard(place, selected) {
    const card = document.createElement('div');
    card.className = 'competitor-card';
    const title = document.createElement('h3');
    title.textContent = place.properties.name || 'Конкурент без названия';
    card.append(title);
    const fields = [
      `Бренд · ${place.properties.brand || 'не указан'}`,
      `Источник · ${sourceNames[place.properties.source] ?? place.properties.source ?? 'не указан'}`,
    ];
    if (selected) {
      const coordinate = new window.maplibregl.LngLat(...place.geometry.coordinates);
      const meters = coordinate.distanceTo(
        new window.maplibregl.LngLat(selected.lon, selected.lat),
      );
      fields.push(
        `До выбранного адреса · ${new Intl.NumberFormat('ru-RU').format(Math.round(meters))} м`,
      );
    }
    for (const label of fields) {
      const line = document.createElement('p');
      line.textContent = label;
      card.append(line);
    }
    return card;
  }

  return async function create(container, initialCity, onSelect) {
    const [style] = await Promise.all([
      loadJson('/basemap/style.json'),
      loadScript('vendor/maplibre-gl.js'),
      loadScript('vendor/h3-js.umd.js'),
    ]);
    const api = window.maplibregl;
    const map = new api.Map({
      container,
      style,
      center: [...initialCity.center].reverse(),
      zoom: initialCity.zoom,
      minZoom: minimumZoom,
      maxZoom: maximumZoom,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      transformRequest: (url) => ({ url: new URL(url, location.origin).href }),
      locale: { 'Map.Title': 'Карта ГеоСтарта', 'Popup.Close': 'Закрыть карточку' },
    });
    try {
      await waitForMap(map);
      addLayers(map);
    } catch (error) {
      map.remove();
      throw error;
    }
    let city;
    let boundaries = {};
    let selected;
    let popup;
    let items = [];
    let hasCompetitors = false;
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container);
    function chooseAt(pixel) {
      if (container.closest('[aria-busy="true"]')) return;
      const layers = hasCompetitors ? [competitorLayer, cellLayer] : [cellLayer];
      const features = map.queryRenderedFeatures(pixel, { layers });
      const competitor = features.find(({ layer }) => layer.id === competitorLayer);
      if (competitor) {
        popup?.remove();
        popup = new api.Popup({ maxWidth: '245px' })
          .setLngLat(competitor.geometry.coordinates)
          .setDOMContent(competitorCard(competitor, selected))
          .addTo(map);
        return;
      }
      const cell = features.find(({ layer }) => layer.id === cellLayer);
      if (!cell) return;
      const [lat, lon] = window.h3.cellToLatLng(cell.properties.h3);
      onSelect({ lat, lon });
    }
    map.on('click', (event) => chooseAt(event.point));
    map.on('mousemove', (event) => {
      const layerIds = hasCompetitors ? [competitorLayer, cellLayer] : [cellLayer];
      const available = map.queryRenderedFeatures(event.point, { layers: layerIds }).length;
      map.getCanvas().style.cursor = available ? 'pointer' : '';
    });

    function recenter() {
      if (city)
        map.jumpTo({
          center: [...city.center].reverse(),
          zoom: city.zoom,
          padding: { top: 0, bottom: 0, left: 0, right: 0 },
        });
    }
    function showBoundary() {
      const boundary = boundaries[city.code];
      map.getSource(boundaryLayer).setData(boundary ?? collection());
      if (!boundary) return;
      const [west, south, east, north] = boundary.bbox;
      map.setMaxBounds([
        [west - boundsMargin, south - boundsMargin],
        [east + boundsMargin, north + boundsMargin],
      ]);
    }
    function setCity(nextCity) {
      if (city?.code === nextCity.code) return;
      city = nextCity;
      map.setMaxBounds(null);
      recenter();
      showBoundary();
    }
    void loadJson('data/boundaries.json')
      .catch(() => ({}))
      .then((data) => {
        boundaries = data ?? {};
        if (city) showBoundary();
      });
    function paint(metric, max, palette, onlyPayback) {
      const subdued = ['get', 'subdued'];
      map.setPaintProperty(cellLayer, 'fill-color', colorFor(metric, max, palette));
      map.setPaintProperty(cellLayer, 'fill-opacity', [
        'case',
        subdued,
        mutedOpacity,
        metric === 'profit'
          ? ['case', ['>=', ['get', 'profit_p50'], max], endpointOpacity, usualOpacity]
          : usualOpacity,
      ]);
      map.setFilter(cellLayer, onlyPayback ? ['==', subdued, false] : null);
      container.dataset.visibleCells = String(
        items.filter(
          (item) =>
            item.populated &&
            (!onlyPayback || (item.profit_p50 >= 0 && item.payback_months_p50 != null)),
        ).length,
      );
    }
    function paintCompetitors(visible) {
      hasCompetitors = visible;
      map.setLayoutProperty(competitorLayer, 'visibility', visible ? 'visible' : 'none');
      if (!visible) popup?.remove();
    }
    return {
      setCity,
      data(nextItems, competitors) {
        items = nextItems;
        map.getSource(cellLayer).setData(makeCells(items));
        map.getSource(competitorLayer).setData(
          collection(
            competitors.map((place) =>
              feature('Point', [place.lon, place.lat], {
                name: place.name,
                brand: place.brand,
                source: place.source,
              }),
            ),
          ),
        );
      },
      paint,
      paintCompetitors,
      recenter,
      zoom: (direction) => map.zoomTo(map.getZoom() + direction),
      centerSelection: () => chooseAt(map.project(map.getCenter())),
      panBy(key) {
        if (!Object.hasOwn(directions, key)) return false;
        map.panBy(directions[key]);
        return true;
      },
      setSelected(location, offset) {
        selected = location;
        popup?.remove();
        map.getSource(selectionLayer).setData(collection(location ? [point(location)] : []));
        if (location && offset)
          map.easeTo({ center: [location.lon, location.lat], offset, duration: 300 });
      },
    };
  };
})();
