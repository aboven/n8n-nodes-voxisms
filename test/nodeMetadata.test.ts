import { VoxiSms } from '../nodes/VoxiSms/VoxiSms.node';
import sendMetadata from '../nodes/VoxiSms/VoxiSms.node.json';
import { VoxiSmsTrigger } from '../nodes/VoxiSmsTrigger/VoxiSmsTrigger.node';
import triggerMetadata from '../nodes/VoxiSmsTrigger/VoxiSmsTrigger.node.json';

it.each([
	['Send', new VoxiSms().description, sendMetadata],
	['Trigger', new VoxiSmsTrigger().description, triggerMetadata],
])('matches %s metadata to its current runtime version', (_name, description, metadata) => {
	expect(metadata.nodeVersion).toBe(description.defaultVersion!.toFixed(1));
	expect(metadata.codexVersion).toBe('1.0');
});
