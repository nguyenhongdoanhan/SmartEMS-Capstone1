import PlacesPage from "../../components/PlacesPage";
import { hospitals } from "../../services/api";

export default function Hospitals() {
  return <PlacesPage title="Bệnh viện" api={hospitals} withPhone mapKind="hospitals" />;
}
