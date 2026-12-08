// Builders shared by the nvim-relay tests.
import { requestId, type RelayRequest, type RequestId } from "./protocol";

/** A RequestId for a test, through the one real constructor. */
export const idOf = (raw: string): RequestId => {
	const id = requestId(raw);
	if (id === null) throw new Error(`not a request id: ${JSON.stringify(raw)}`);
	return id;
};

export const relayRequest = (over: Partial<Omit<RelayRequest, "id">> & { id?: string } = {}): RelayRequest => ({
	delivery: "submit",
	urgency: "followUp",
	text: "t",
	...over,
	id: idOf(over.id ?? "x"),
});

export type Sent = Readonly<{ text: string; deliverAs?: string }>;

/** A sendUserMessage stand-in that records each call. */
export const recordSends = (): Readonly<{
	sent: Sent[];
	sendUserMessage: (text: string, opts?: { deliverAs?: string }) => void;
}> => {
	const sent: Sent[] = [];
	return {
		sent,
		sendUserMessage: (text, opts) => {
			sent.push({ text, ...(opts?.deliverAs ? { deliverAs: opts.deliverAs } : {}) });
		},
	};
};
