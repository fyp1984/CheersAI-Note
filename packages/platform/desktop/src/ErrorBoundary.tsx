// 错误边界：任何渲染异常显示可复制的错误信息，而不是白屏（便于联调与用户反馈）。
import React from "react";

type State = { error: Error | null };

export default class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State { return { error }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("渲染异常:", error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      const e = this.state.error;
      return (
        <div style={{ padding: 24, fontFamily: "monospace", color: "#c00", whiteSpace: "pre-wrap" }}>
          <h2>界面出现异常</h2>
          <p>请把以下信息反馈给开发者：</p>
          <pre style={{ background: "#fff3f3", padding: 12, borderRadius: 8, overflow: "auto" }}>{String(e?.stack || e?.message || e)}</pre>
          <button onClick={() => { this.setState({ error: null }); }}>重试</button>
        </div>
      );
    }
    return this.props.children;
  }
}
