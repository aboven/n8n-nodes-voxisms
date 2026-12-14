import {
	NodeHelpers,
	Workflow,
	validateNodeCredentials,
	type INode,
	type INodeExecutionData,
	type INodeParameters,
	type INodeTypes,
	type NodeParameterValueType,
} from 'n8n-workflow';

import { VoxiSms } from '../nodes/VoxiSms/VoxiSms.node';

const send = new VoxiSms();
const nodeTypes: INodeTypes = {
	getByName: () => send,
	getByNameAndVersion: () => send,
	getKnownTypes: () => ({}),
};

function savedWorkflow(typeVersion: number, parameters: INodeParameters, groupAccess: boolean) {
	const credentialType = groupAccess ? 'voxiSmsGroupApi' : 'voxiSmsApi';
	const original: INode = {
		id: 'send', name: 'VoxiSMS', type: 'voxiSms', typeVersion, position: [0, 0],
		parameters: { resource: 'sms', operation: 'send', recipient: '+12025550101', message: 'Hello', ...parameters },
		credentials: { [credentialType]: { id: 'existing-credential', name: 'Existing connection' } },
	};
	function load(node: INode) {
		return new Workflow({
			id: 'saved-workflow', nodes: [node], connections: {}, active: false, nodeTypes,
		});
	}
	const initial = load(JSON.parse(JSON.stringify(original)) as INode).nodes.VoxiSMS;
	const saved: INode = {
		...initial,
		parameters: NodeHelpers.getNodeParameters(
			send.description.properties, initial.parameters, false, false, initial, send.description,
		) ?? {},
	};
	// Exercise the same normalization on both sides of a save/reload; a parameter-only
	// mock would miss IDs discarded before the node's execute method runs.
	const workflow = load(JSON.parse(JSON.stringify(saved)) as INode);
	const node = workflow.nodes.VoxiSMS;
	expect(node.typeVersion).toBe(typeVersion);
	expect(node.credentials).toEqual(original.credentials);
	expect(validateNodeCredentials(saved, send)).toEqual([]);
	expect(validateNodeCredentials(node, send)).toEqual([]);
	return { workflow, node, saved };
}

function execution(workflow: Workflow, items: INodeExecutionData[]) {
	const node = workflow.nodes.VoxiSMS;
	const request = jest.fn().mockResolvedValue({
		statusCode: 202,
		body: { messageId: 'accepted', status: 'accepted', extra: 'legacy-output' },
	});
	const getNodeParameter = (key: string, itemIndex: number, fallback?: unknown) => {
		const value = key.split('.').reduce<unknown>((current, part) => (
			current && typeof current === 'object' ? (current as Record<string, unknown>)[part] : undefined
		), node.parameters);
		return value === undefined ? fallback : workflow.expression.getParameterValue(
			value as NodeParameterValueType, null, 0, itemIndex, node.name, items, 'manual', {},
		);
	};
	return {
		request,
		ctx: {
			getInputData: () => items,
			getNode: () => node,
			getNodeParameter,
			helpers: { httpRequestWithAuthentication: request },
			continueOnFail: () => false,
		},
	};
}

describe('saved workflow compatibility after optional field reorganization', () => {
	it.each([1, 2, 2.1])('preserves version %s legacy IDs, credentials and output after save/reload', async (version) => {
		const id = '={{ "legacy:" + $json.reference }}';
		const parameters: INodeParameters = {
			...(version === 1 ? {} : { authMethod: 'legacy' }),
			...(version < 2.1 ? { id } : { additionalOptions: { id, replyToMessageId: 'must-not-be-sent' } }),
		};
		const { workflow, node } = savedWorkflow(version, parameters, false);
		expect(version < 2.1 ? node.parameters.id : node.parameters.additionalOptions).toEqual(
			version < 2.1 ? id : { id },
		);
		const { ctx, request } = execution(workflow, [{ json: { reference: 'retained' } }]);
		const result = await send.execute.call(ctx as never);
		expect(request).toHaveBeenCalledTimes(1);
		expect(request.mock.calls[0][0]).toBe('voxiSmsApi');
		expect(request.mock.calls[0][1].url).toBe('https://api.voxisms.com/v2/enqueue-message');
		expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
			id: 'legacy:retained', recipient: '+12025550101', message: 'Hello', source: 'n8n',
		});
		expect(result[0][0].json).toEqual(version === 1
			? { messageId: 'accepted', status: 'accepted', extra: 'legacy-output' }
			: { messageId: 'accepted' });
	});

	it.each([2, 2.1])('preserves version %s reply expressions and stable IDs per input item after save/reload', async (version) => {
		const options = {
			id: '={{ "reply:" + $json.messageId }}',
			replyToMessageId: '={{ $json.messageId }}',
		};
		const { workflow, node, saved } = savedWorkflow(version, {
			recipient: '={{ $json.fromNumber }}',
			...(version === 2 ? options : { additionalOptions: options }),
		}, true);
		expect(saved.parameters).not.toHaveProperty('authMethod');
		if (version === 2) {
			expect(node.parameters).toMatchObject(options);
			expect(node.parameters).not.toHaveProperty('additionalOptions');
		} else {
			expect(node.parameters.additionalOptions).toEqual(options);
			expect(node.parameters).not.toHaveProperty('id');
			expect(node.parameters).not.toHaveProperty('replyToMessageId');
		}
		const items = [
			{ json: { messageId: 'incoming-a', fromNumber: '+12025550101' } },
			{ json: { messageId: 'incoming-b', fromNumber: '+12025550102' } },
		];
		const { ctx, request } = execution(workflow, items);
		await send.execute.call(ctx as never);
		await send.execute.call(ctx as never);
		expect(request).toHaveBeenCalledTimes(4);
		for (const [index, call] of request.mock.calls.entries()) {
			const incoming = items[index % items.length].json;
			expect(call[0]).toBe('voxiSmsGroupApi');
			expect(call[1].url).toBe('https://api.voxisms.com/v2/messages');
			expect(JSON.parse(call[1].body)).toEqual({
				id: `reply:${incoming.messageId}`, to: incoming.fromNumber, message: 'Hello',
				replyToMessageId: incoming.messageId,
			});
		}
	});

	it.each([{}, { id: '', replyToMessageId: '' }])('keeps new-node empty options %j as an ordinary send', async (options) => {
		const { workflow } = savedWorkflow(2.1, { additionalOptions: options }, true);
		const { ctx, request } = execution(workflow, [{ json: {} }]);
		await send.execute.call(ctx as never);
		await send.execute.call(ctx as never);
		const bodies = request.mock.calls.map((call) => JSON.parse(call[1].body));
		for (const body of bodies) {
			expect(body).toEqual({
				id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
				to: '+12025550101', message: 'Hello',
			});
		}
		expect(bodies[0].id).not.toBe(bodies[1].id);
	});
});
