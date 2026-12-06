const reportRent = (() => {
  const maxOffers = 5;
  const nearbyRadiusMeters = 3000;
  const metersPerKilometer = 1000;
  const earthRadiusMeters = 6_371_000;
  const radiansPerDegree = Math.PI / 180;
  const types = {center: 'Центр', middle: 'Срединная зона', periphery: 'Периферия'};
  const paths = new Map();
  const number = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});

  function load(city) {
    if (!paths.has(city)) {
      paths.set(city, import(`./data/rent-${city}.js`).then(({default: data}) => data).catch(() => {
        paths.delete(city);
        return null;
      }));
    }
    return paths.get(city);
  }

  function closest(offers, point) {
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) return null;
    const latitude = point.lat * radiansPerDegree;
    return offers.map((offer) => {
      const offerLatitude = offer.lat * radiansPerDegree;
      const deltaLongitude = (offer.lon - point.lon) * radiansPerDegree;
      const chord = Math.sin((offerLatitude - latitude) / 2) ** 2 +
        Math.cos(latitude) * Math.cos(offerLatitude) * Math.sin(deltaLongitude / 2) ** 2;
      return {...offer, distance: 2 * earthRadiusMeters * Math.asin(Math.sqrt(Math.min(1, chord)))};
    })
      .filter(({distance}) => distance <= nearbyRadiusMeters)
      .sort((first, second) => first.distance - second.distance).slice(0, maxOffers);
  }

  function displayDate(value) {
    return value.split('-').reverse().join('.');
  }

  function distanceLabel(meters) {
    return meters < metersPerKilometer ? `${Math.round(meters)} м` :
      `${number.format(meters / metersPerKilometer)} км`;
  }

  return {load, closest, types, displayDate, distanceLabel};
})();
