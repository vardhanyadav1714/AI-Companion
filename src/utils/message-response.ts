export type MessageLike = {
  _id: { toString(): string };
  role: "user" | "assistant";
  content: string;
  createdAt: Date;
  metadata?: { kind?: string; media?: { id: string; mimeType: string; size: number; path: string } };
};

export function serializeMessage(message: MessageLike) {
  const media = message.metadata?.media;
  return {
    id: message._id.toString(), role: message.role, content: message.content,
    ...(media && /^[a-f0-9]{24}$/i.test(media.id) ? {
      media: { id: media.id, mimeType: media.mimeType, size: media.size, path: `/api/v1/media/${media.id}` },
      kind: message.metadata?.kind
    } : {}),
    createdAt: message.createdAt.toISOString()
  };
}
