import assert from 'node:assert/strict';
import { analyzeWorkflow, inspectWorkflowFormat } from '../src/workflows.js';

const canvasWorkflow = {
  nodes: [{ id: 1, type: 'CLIPTextEncode', widgets_values: ['prompt'] }],
  links: [],
};

const apiWorkflow = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: 'portrait', clip: ['4', 0] }, _meta: { title: 'Positive Prompt' } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['4', 0] }, _meta: { title: 'Negative Prompt' } },
  '3': { class_type: 'KSampler', inputs: { seed: 123, steps: 24, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['5', 0], positive: ['1', 0], negative: ['2', 0], latent_image: ['6', 0] } },
  '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'test.safetensors' } },
  '5': { class_type: 'ModelSamplingSD3', inputs: { model: ['4', 0], shift: 3 } },
  '6': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'Mingle' } },
};

assert.equal(inspectWorkflowFormat('{bad json').format, 'invalid');
assert.equal(inspectWorkflowFormat(canvasWorkflow).format, 'canvas');
assert.match(inspectWorkflowFormat(canvasWorkflow).message, /Save \(API Format\)/);
assert.equal(inspectWorkflowFormat(apiWorkflow).format, 'api');
assert.equal(inspectWorkflowFormat({ foo: { inputs: {} } }).format, 'unsupported');

const analysis = analyzeWorkflow(apiWorkflow);
assert.ok(analysis);
assert.equal(analysis.mapping.positive, '1');
assert.equal(analysis.mapping.negative, '2');
assert.equal(analysis.mapping.width, '6');
assert.equal(analysis.mapping.height, '6');
assert.equal(analysis.mapping.steps, '3');
assert.equal(analysis.mapping.batchSize, '6');
assert.equal(analysis.report.detected.positive, true);
assert.equal(analysis.report.detected.negative, true);

console.log('PASS  ComfyUI workflow format detection and API node analysis');
