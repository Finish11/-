/**
 * Устанавливает подменный мост ДО того, как appUpdate.ts прочитает его при
 * импорте. Подключается первым импортом в main.sim.tsx.
 */
import { simBridge } from './bridge';

(window as unknown as { __PULSENET_SIM_BRIDGE__?: unknown }).__PULSENET_SIM_BRIDGE__ = simBridge;
