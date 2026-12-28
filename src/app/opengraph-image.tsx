import { ImageResponse } from "next/og";

export const alt = "KernelHub. From first hello to paid, in one place.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OgImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#eef2ee", padding: 80, color: "#12211e" }}>
        <div style={{ display: "flex", fontSize: 40 }}>KernelHub</div>
        <div style={{ display: "flex", flexDirection: "column", fontSize: 96, lineHeight: 1.05 }}><span>From first hello</span><span>to paid, in one place</span></div>
        <div style={{ display: "flex", height: 16, width: "100%", borderRadius: 8, background: "#f26a1b" }} />
      </div>
    ),
    size
  );
}
