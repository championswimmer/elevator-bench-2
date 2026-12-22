import { ElevatorSim } from './engine';
import { createUI } from './ui';

const sim = new ElevatorSim();
const ui = createUI(sim);
ui.start();
