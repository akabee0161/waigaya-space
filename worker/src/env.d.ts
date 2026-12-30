interface Env {
  ROOMS: DurableObjectNamespace<import("./room").EventRoom>;
  REGISTRY: DurableObjectNamespace<import("./registry").CreationRegistry>;
  IMAGES: KVNamespace;
}

declare namespace Cloudflare {
  interface Env extends globalThis.Env {}
  interface GlobalProps {
    mainModule: typeof import("./index");
    durableNamespaces: "EventRoom" | "CreationRegistry";
  }
}
