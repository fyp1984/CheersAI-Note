// 错误边界：任何渲染异常显示可复制的错误信息，而不是白屏（便于联调与用户反馈）。
import React from "react";

import { invoke } from "@tauri-apps/api/core";
import { useI18n, type Locale } from "./i18n";

function ErrorView({ error, retry }: { error: Error; retry: () => void }) {
  const { locale } = useI18n();
  // The root boundary also wraps the app's language provider.
  const [saved, setSaved] = React.useState<Locale>();
  React.useEffect(() => {
    void invoke<string | null>("locale_get").then(value => {
      if (value === "en" || value === "zh-CN") setSaved(value);
    }).catch(() => undefined);
  }, []);
  const en = (saved ?? locale) === "en";
  return (
    <div role="alert" lang={saved ?? locale} style={{ padding: 24, fontFamily: "monospace", color: "#c00", whiteSpace: "pre-wrap" }}>
      <h2>{en ? "Something went wrong" : "界面出现异常"}</h2>
      <p>{en ? "Check for sensitive details before sharing this report with the developers." : "向开发者反馈以下信息前，请检查是否包含敏感内容。"}</p>
      <pre style={{ background: "#fff3f3", padding: 12, borderRadius: 8, overflow: "auto" }}>{String(error.stack || error.message || error)}</pre>
      <button onClick={retry}>{en ? "Retry" : "重试"}</button>
    </div>
  );
}

type State = { error: Error | null };

export default class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State { return { error }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return <ErrorView error={this.state.error} retry={() => this.setState({ error: null })} />;
    }
    return this.props.children;
  }
}
