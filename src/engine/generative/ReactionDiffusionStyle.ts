/**
 * Gray-Scott Reaction-Diffusion Worker-Grid Style Plugin.
 * Supports Mitosis, Coral, Spirals, and Maze Turing pattern presets, interactive
 * pointer perturbations (`injectDrop`), and zero-copy Transferable Worker stepping.
 */

import type { WorkerGridStylePlugin } from '../../registry/types';
import { GrayScottSimulation } from './workers/grayScottKernel';

export { GRAY_SCOTT_PRESETS, GrayScottSimulation } from './workers/grayScottKernel';

export const ReactionDiffusionStyle: WorkerGridStylePlugin = {
  mode: 'generative',
  executionMode: 'worker-grid',
  id: 'reaction-diffusion',
  name: 'Reaction-Diffusion',
  category: 'reaction-diffusion',
  description:
    'Gray-Scott coupled reaction-diffusion PDEs with 9-point Laplacian, toroidal boundaries, and interactive chemical seeding.',
  defaultRamp: 'dense',
  supportsDirectionalGlyphs: false,
  fixedTimestepHz: 60,
  uniformSchema: [
    {
      id: 'preset',
      uniformName: 'u_preset',
      label: 'Pattern Preset',
      kind: 'select',
      group: 'simulation',
      options: [
        { value: 'mitosis', label: 'Mitosis' },
        { value: 'coral', label: 'Coral' },
        { value: 'spirals', label: 'Spirals' },
        { value: 'maze', label: 'Maze' },
      ],
      default: 'coral',
    },
    {
      id: 'stepsPerFrame',
      uniformName: 'u_stepsPerFrame',
      label: 'Sub-Steps / Frame',
      kind: 'slider',
      group: 'simulation',
      min: 1,
      max: 24,
      step: 1,
      default: 8,
    },
    {
      id: 'diffusionU',
      uniformName: 'u_diffusionU',
      label: 'Diffusion U',
      kind: 'slider',
      group: 'simulation',
      min: 0.05,
      max: 0.24,
      step: 0.01,
      default: 0.2,
    },
    {
      id: 'diffusionV',
      uniformName: 'u_diffusionV',
      label: 'Diffusion V',
      kind: 'slider',
      group: 'simulation',
      min: 0.02,
      max: 0.2,
      step: 0.01,
      default: 0.1,
    },
  ] as const,

  createSimulation(cols: number, rows: number, seed: number): GrayScottSimulation {
    return new GrayScottSimulation(cols, rows, seed);
  },
};
