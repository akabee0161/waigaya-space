import { useCallback, useEffect, useRef, useState } from "react";
import type { Comment } from "../../../shared/protocol";
import { ApiError, findEvent, roomSocketUrl, uploadImage as upload } from "../api";
import { RoomConnection, type RoomStatus } from "../room-connection";

/** イベントにつなぎ、コメントとリアクションをリアルタイムに受け取る */
export function useRoom(code: string) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<RoomStatus>("connecting");
  const connectionRef = useRef<RoomConnection | null>(null);

  useEffect(() => {
    setComments([]);
    setLoading(true);
    setStatus("connecting");
    const connection = new RoomConnection({
      url: roomSocketUrl(code),
      checkEvent: async () => (await findEvent(code)) !== null,
      onHistory: (history) => {
        setComments(history);
        setLoading(false);
      },
      onComment: (comment) => setComments((prev) => [...prev, comment]),
      onReaction: (commentId, reactions) =>
        setComments((prev) => prev.map((c) => (c.commentId === commentId ? { ...c, reactions } : c))),
      onStatus: (next) => {
        setStatus(next);
        if (next !== "connecting" && next !== "reconnecting") setLoading(false);
      },
    });
    connectionRef.current = connection;
    connection.start();

    const retry = () => {
      if (document.visibilityState === "visible") connection.retryNow();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
      connection.dispose();
      connectionRef.current = null;
    };
  }, [code]);

  const send = useCallback(
    (message: Parameters<RoomConnection["send"]>[0]) =>
      connectionRef.current?.send(message) ?? Promise.reject(new ApiError("disconnected")),
    []
  );

  const postComment = useCallback(
    (content: string, authorName: string, imageKey?: string) => send({ type: "comment", content, authorName, imageKey }),
    [send]
  );
  const reactToComment = useCallback(
    (commentId: string, emoji: string, action: "add" | "remove") => send({ type: "react", commentId, emoji, action }),
    [send]
  );
  const uploadImage = useCallback((image: Blob) => upload(code, image), [code]);

  return { comments, loading, status, postComment, uploadImage, reactToComment };
}
