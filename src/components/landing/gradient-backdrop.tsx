"use client";

import { ShaderGradient, ShaderGradientCanvas } from "@shadergradient/react";

/** Moving colour behind the hero thread (ShaderGradient, MIT). Loaded on demand. */
export default function GradientBackdrop({ active }: { active: boolean }) {
  return (
    <ShaderGradientCanvas style={{ position: "absolute", inset: 0 }} pixelDensity={1} fov={40} pointerEvents="none">
      <ShaderGradient control="props" type="waterPlane" animate={active ? "on" : "off"} uSpeed={0.12} uStrength={1.6} uDensity={1.2} uFrequency={5.5} color1="#2f8577" color2="#9fd3c3" color3="#f0a56b" cAzimuthAngle={180} cPolarAngle={95} cDistance={3.2} cameraZoom={1} positionX={0} positionY={0} positionZ={0} rotationX={0} rotationY={10} rotationZ={50} lightType="3d" brightness={1.1} grain="off" reflection={0.1} wireframe={false} />
    </ShaderGradientCanvas>
  );
}
