import { requestError } from '../shared/requestError';
import { randomUUID } from 'crypto';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	AUTH_METHOD,
	authMethodProperties,
	credentialDescriptions,
	credentialFor,
	resolveAuthMethod,
} from '../shared/authentication';

const API_URL = 'https://api.voxisms.com/v2';

// Best-effort JSON parse of an HTTP response body. n8n's httpRequest usually parses a
// JSON response into an object already, but a string can come back (e.g. non-JSON
// content-type); handle both so the caller always gets a plain object.
function toObject(body: unknown): IDataObject {
	if (body && typeof body === 'object') {
		return body as IDataObject;
	}
	if (typeof body === 'string') {
		try {
			return JSON.parse(body) as IDataObject;
		} catch {
			return { response: body };
		}
	}
	return {};
}

// Extract the server's `{ error }` message from a v2 error body, if present.
function serverErrorMessage(body: unknown): string | undefined {
	const parsed = toObject(body);
	return typeof parsed.error === 'string' ? parsed.error : undefined;
}

function publicResponse(body: unknown, groupAccess: boolean): IDataObject {
	const parsed = toObject(body);
	return {
		...(typeof parsed.messageId === 'string' ? { messageId: parsed.messageId } : {}),
		...(groupAccess && typeof parsed.status === 'string' ? { status: parsed.status } : {}),
	};
}

export class VoxiSms implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'VoxiSMS',
		name: 'voxiSms',
		icon: { light: 'file:voxisms.svg', dark: 'file:voxisms.dark.svg' },
		group: ['output'],
		version: [1, 2, 2.1],
		defaultVersion: 2.1,
		description: 'Send an SMS via VoxiSMS',
		defaults: {
			name: 'VoxiSMS',
		},
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: credentialDescriptions,
		properties: [
			...authMethodProperties,
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'SMS',
						value: 'sms',
					},
				],
				default: 'sms',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['sms'],
					},
				},
				options: [
					{
						name: 'Send',
						value: 'send',
						description: 'Send an SMS message',
						action: 'Send SMS message',
					},
				],
				default: 'send',
			},
			{
				displayName: 'Recipient',
				name: 'recipient',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. +12025550101',
				description: 'Phone number in E.164 format (e.g. +12025550101). For replies, map fromNumber from the inbound trigger.',
				displayOptions: {
					show: {
						resource: ['sms'],
						operation: ['send'],
					},
				},
			},
			{
				displayName: 'Message',
				name: 'message',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'The SMS message content, up to 1,600 Unicode characters (code points). Longer text is not truncated.',
				displayOptions: {
					show: {
						resource: ['sms'],
						operation: ['send'],
					},
				},
			},
			// Saved v1/v2 workflows keep their parameter paths; n8n drops undeclared values.
			{
				displayName: 'Message ID',
				name: 'id',
				type: 'string',
				default: '',
				description: 'Optional outgoing message reference. Group API keys accept 1–128 ASCII characters: A–Z, a–z, 0–9, _, :, - and deduplicate the same ID and payload. Leave empty to generate a new UUID each execution; Retry On Fail can then send duplicates.',
				displayOptions: {
					show: {
						'@version': [1, 2],
						resource: ['sms'],
						operation: ['send'],
					},
				},
			},
			{
				displayName: 'Reply to Message ID',
				name: 'replyToMessageId',
				type: 'string',
				default: '',
				displayOptions: {
					show: { '@version': [2], [AUTH_METHOD]: ['apiKey'], resource: ['sms'], operation: ['send'] },
				},
				description: 'Map messageId from the inbound trigger, not eventId. Leave empty for an ordinary send.',
				hint: 'Map the incoming Message ID to reply from the same phone and SIM.',
			},
			{
				displayName: 'Additional Options',
				name: 'additionalOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: { '@version': [2.1], resource: ['sms'], operation: ['send'] },
				},
				options: [
					{
						displayName: 'Message ID',
						name: 'id',
						type: 'string',
						default: '',
						description: 'Optional outgoing message reference. Group API keys accept 1–128 ASCII characters: A–Z, a–z, 0–9, _, :, - and deduplicate the same ID and payload. Leave empty to generate a new UUID each execution; Retry On Fail can then send duplicates.',
					},
					{
						displayName: 'Reply to Message ID',
						name: 'replyToMessageId',
						type: 'string',
						default: '',
						displayOptions: { show: { '/authMethod': ['apiKey'] } },
						description: 'Map messageId from the inbound trigger, not eventId. Leave empty for an ordinary send.',
						hint: 'Map the incoming Message ID to reply from the same phone and SIM.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const { typeVersion } = this.getNode();
		const authMethod = resolveAuthMethod(
			typeVersion,
			typeVersion >= 2 ? this.getNodeParameter(AUTH_METHOD, 0, 'apiKey') : undefined,
		);
		if (!authMethod) {
			throw new NodeOperationError(this.getNode(), 'Select an Authentication method for VoxiSMS');
		}
		const groupAccess = authMethod === 'apiKey';
		const credentialType = credentialFor(authMethod);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource !== 'sms' || operation !== 'send') {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operation}" is not supported`,
						{
							itemIndex: i,
							description: 'Select "Send" as the operation for the SMS resource.',
						},
					);
				}

				const recipient = this.getNodeParameter('recipient', i) as string;
				const message = this.getNodeParameter('message', i) as string;
				const optionPath = typeVersion >= 2.1 ? 'additionalOptions.' : '';
				const id = this.getNodeParameter(`${optionPath}id`, i, '') as string;
				const replyToMessageId = groupAccess
					? (this.getNodeParameter(`${optionPath}replyToMessageId`, i, '') as string)
					: '';

				// Serialize EXACTLY ONCE and send that string verbatim: the credential signs the
				// bytes it is handed, so re-encoding an object here would reorder keys and break
				// the signature.
				const bodyString = JSON.stringify(groupAccess ? {
					id: id || randomUUID(),
					to: recipient,
					message,
					...(replyToMessageId ? { replyToMessageId } : {}),
				} : {
					id: id || randomUUID(),
					recipient,
					message,
					source: 'n8n',
				});

				// returnFullResponse: read the status ourselves for friendly errors.
				// ignoreHttpStatusErrors: don't throw on non-2xx — we map them below.
				let response;
				try {
					response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						credentialType,
						{
							method: 'POST',
							url: `${API_URL}/${groupAccess ? 'messages' : 'enqueue-message'}`,
							headers: { 'Content-Type': 'application/json' },
							body: bodyString,
							json: false,
							returnFullResponse: true,
							ignoreHttpStatusErrors: true,
						},
					);
				} catch (error) {
					throw requestError(this.getNode(), error, i);
				}

				const statusCode = response.statusCode;
				const body = response.body;

				if (statusCode >= 200 && statusCode < 300) {
					// Saved version 1 workflows keep their original response fields.
					returnData.push({ json: typeVersion === 1 ? toObject(body) : publicResponse(body, groupAccess), pairedItem: { item: i } });
					continue;
				}

				// Map the API's { error } response to an actionable message.
				const serverError = serverErrorMessage(body);
				let errorMessage: string;
				let errorDescription: string | undefined;
				if (groupAccess && statusCode === 403) {
					errorMessage = serverError || 'Sending is not permitted by the subscription, or the recipient has opted out.';
				} else if (statusCode === 401 || statusCode === 403) {
					errorMessage = 'VoxiSMS did not accept the credentials on this request';
					errorDescription = groupAccess
						? 'Check the API key in the VoxiSMS API credential.'
						: 'Check the Customer ID and Token in the VoxiSMS Legacy API credential, and make sure your system clock is accurate (within 5 minutes of server time).';
				} else if (statusCode === 400) {
					errorMessage = serverError || 'VoxiSMS rejected the request';
				} else if (statusCode === 405) {
					errorMessage = 'VoxiSMS does not allow this request method';
				} else if (statusCode >= 500) {
					errorMessage = serverError || 'VoxiSMS is temporarily unavailable';
					errorDescription = 'Wait a moment and try again.';
				} else {
					errorMessage = serverError || `VoxiSMS returned status code ${statusCode}`;
				}

				throw new NodeApiError(this.getNode(), { message: errorMessage } as JsonObject, {
					message: errorMessage,
					description: errorDescription,
					httpCode: String(statusCode),
					itemIndex: i,
				});
			} catch (error) {
				const safeError = error instanceof NodeApiError || error instanceof NodeOperationError
					? error : requestError(this.getNode(), error, i);
				if (this.continueOnFail()) {
					returnData.push({ json: { error: safeError.message }, pairedItem: { item: i } });
					continue;
				}
				throw safeError;
			}
		}

		return [returnData];
	}
}
