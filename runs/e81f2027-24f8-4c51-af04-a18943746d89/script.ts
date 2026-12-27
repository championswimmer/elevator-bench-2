import { Building } from './src/Building';
import { SimulationLoop } from './src/SimulationLoop';
import { BuildingView } from './src/ui/BuildingView';
import { CabinPanels } from './src/ui/CabinPanels';
import { Controls } from './src/ui/Controls';
import { StatusPanel } from './src/ui/StatusPanel';

const building = new Building();
const loop = new SimulationLoop(building);

const views = [
  new BuildingView(building),
  new CabinPanels(building),
  new StatusPanel(building),
  new Controls(building, loop),
];

loop.start(() => {
  for (const view of views) view.render();
});
