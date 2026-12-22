/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
  /** Capacitor iOS/Android only when `VITE_API_BASE` is unset (default http://127.0.0.1:8080). */
  readonly VITE_NATIVE_API_BASE?: string;
  /** Demo backend base for demo sessions (default: `<api base>/demo-api`). */
  readonly VITE_DEMO_API_BASE?: string;
  /** Post-login path for the Ionic router (default `/tab3`). */
  readonly VITE_POST_LOGIN_PATH?: string;
  /** Must match Django group / JWT `realm_access.roles` for intake editors. */
  readonly VITE_MEDITAP_RECORD_EDITOR_ROLE?: string;
  readonly VITE_EPIC_DEVELOPER_PORTAL_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
