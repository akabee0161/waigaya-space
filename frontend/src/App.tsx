import { useState, useEffect, useRef } from "react";
import { JoinEvent } from "./components/JoinEvent";
import { CreateEvent } from "./components/CreateEvent";
import { EventRoom } from "./components/EventRoom";
import { findEvent } from "./api";
import type { Event } from "../../shared/protocol";

type Screen = "join" | "create" | "room";

const roomPath = (code: string) => `/e/${encodeURIComponent(code)}`;

// /e/<参加コード> から参加コードを取り出す
const codeFromPath = (): string | null => {
  const m = window.location.pathname.match(/^\/e\/([^/]+)\/?$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).toUpperCase();
  } catch {
    return null; // 不正なエンコードは参加画面へ
  }
};

export default function App() {
  const [screen, setScreen] = useState<Screen>("join");
  const [currentEvent, setCurrentEvent] = useState<Event | null>(null);
  const [restoring, setRestoring] = useState(() => codeFromPath() !== null);
  // restore 呼び出しごとの世代。古い応答が新しい画面を上書きしないようにする
  const restoreGen = useRef(0);
  // 履歴移動のたびに進め、保留中の処理を持つ入力画面を作り直す
  const navGen = useRef(0);
  const [navKey, setNavKey] = useState(0);

  // URL の参加コードからイベントを復元（リロード・URL 共有・戻る/進む）
  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      const gen = ++restoreGen.current;
      const isStale = () => cancelled || gen !== restoreGen.current;
      const code = codeFromPath();
      if (!code) {
        setCurrentEvent(null);
        setScreen("join");
        setRestoring(false);
        return;
      }
      setRestoring(true);
      try {
        const event = await findEvent(code);
        if (isStale()) return;
        if (event) {
          setCurrentEvent(event);
          setScreen("room");
        } else {
          window.history.replaceState(null, "", "/");
          setScreen("join");
        }
      } catch (err) {
        console.error(err);
        if (!isStale()) setScreen("join");
      } finally {
        if (!isStale()) setRestoring(false);
      }
    };
    restore();
    const onPopState = () => {
      navGen.current += 1; // 再描画を待たず同期的に無効化
      setNavKey(navGen.current);
      restore();
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      cancelled = true;
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  const enterRoom = (event: Event) => {
    window.history.pushState(null, "", roomPath(event.participantCode));
    setCurrentEvent(event);
    setScreen("room");
  };

  // 送信開始時（描画時）の世代と、現在の世代が一致する場合のみ入室する
  const guardedEnterRoom = (event: Event) => {
    if (navKey !== navGen.current) return;
    enterRoom(event);
  };
  const handleJoined = guardedEnterRoom;
  const handleCreated = guardedEnterRoom;

  const handleLeave = () => {
    window.history.pushState(null, "", "/");
    setCurrentEvent(null);
    setScreen("join");
  };

  if (restoring) {
    return <div style={styles.page} />;
  }

  if (screen === "room" && currentEvent) {
    return <EventRoom event={currentEvent} onLeave={handleLeave} />;
  }

  if (screen === "create") {
    return (
      <div style={styles.page}>
        <div style={styles.card}>
          <button style={styles.backBtn} onClick={() => setScreen("join")}>
            ← 戻る
          </button>
          <CreateEvent key={navKey} onCreated={handleCreated} />
        </div>
      </div>
    );
  }

  return (
    <JoinEvent
      key={navKey}
      onJoined={handleJoined}
      onCreateNew={() => setScreen("create")}
    />
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: {
    minHeight: "100vh", display: "flex", alignItems: "center",
    justifyContent: "center", background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
    padding: 20,
  },
  card: {
    background: "#fff", borderRadius: 16, padding: "32px 36px",
    width: "100%", maxWidth: 480, boxShadow: "0 20px 60px rgba(0,0,0,0.15)",
  },
  backBtn: {
    background: "transparent", border: "none", cursor: "pointer",
    color: "#4f46e5", fontSize: 14, fontWeight: 600, marginBottom: 16, padding: 0,
  },
};
