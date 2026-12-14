import type { INodeProperties } from 'n8n-workflow';

import { AUTH_METHOD } from '../shared/authentication';

const sendOperation = { resource: ['sms'], operation: ['send'] };

const messageId: INodeProperties = {
	displayName: 'Message ID',
	name: 'id',
	type: 'string',
	default: '',
	description: 'Optional outgoing message reference. Group API keys accept 1–128 ASCII characters: A–Z, a–z, 0–9, _, :, - and deduplicate the same ID and payload. Leave empty to generate a new UUID each execution; Retry On Fail can then send duplicates.',
};

const replyToMessageId: INodeProperties = {
	displayName: 'Reply to Message ID',
	name: 'replyToMessageId',
	type: 'string',
	default: '',
	description: 'Map messageId from the inbound trigger, not eventId. Leave empty for an ordinary send.',
	hint: 'Map the incoming Message ID to reply from the same phone and SIM.',
};

export const sendOptionProperties: INodeProperties[] = [
	// Saved version 1 and 2 nodes store these at the top level. n8n drops undeclared
	// values, so they stay declared for those versions only.
	{ ...messageId, displayOptions: { show: { '@version': [1, 2], ...sendOperation } } },
	{
		...replyToMessageId,
		displayOptions: { show: { '@version': [2], [AUTH_METHOD]: ['apiKey'], ...sendOperation } },
	},
	{
		displayName: 'Additional Options',
		name: 'additionalOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: { '@version': [2.1], ...sendOperation } },
		options: [
			messageId,
			{ ...replyToMessageId, displayOptions: { show: { [`/${AUTH_METHOD}`]: ['apiKey'] } } },
		],
	},
];
