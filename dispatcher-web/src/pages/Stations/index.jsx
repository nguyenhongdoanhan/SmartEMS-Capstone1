import PlacesPage from "../../components/PlacesPage";
import { stations } from "../../services/api";

export default function Stations() {
  return <PlacesPage title="Trạm cấp cứu" api={stations} mapKind="stations" />;
}
