"use client";

import { Component, type ReactNode } from "react";

/** Decoration must never take the page down: any WebGL failure falls back to a still picture. */
export class SafeVisual extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err: unknown) {
    console.warn("[landing] visual disabled:", err instanceof Error ? err.message : err);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
