import { MapContainer, TileLayer, Marker, useMapEvents } from "react-leaflet";

function LocationMarker({
  position,
  setPosition,
}: {
  position: { lat: number; lon: number };
  setPosition: (p: { lat: number; lon: number }) => void;
}) {
  useMapEvents({
    click(e) {
      setPosition({ lat: e.latlng.lat, lon: e.latlng.lng });
    },
  });

  return position === null ? null : (
    <Marker position={[position.lat, position.lon]} />
  );
}

export default function WrfMap({
  center,
  setCenter,
}: {
  center: { lat: number; lon: number };
  setCenter: (p: { lat: number; lon: number }) => void;
}) {
  return (
    <MapContainer
      center={[center.lat, center.lon]}
      zoom={4}
      className="h-full w-full absolute inset-0"
    >
      <TileLayer
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />
      <LocationMarker position={center} setPosition={setCenter} />
    </MapContainer>
  );
}
