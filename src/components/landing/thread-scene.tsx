"use client";

import { useMemo, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";

/** One continuous thread through glass beads: one customer through every stage. */
const POINTS = [
  [-9, -0.4, -1], [-6.6, 0.5, 0], [-4.4, 0.75, 0.2], [-2.2, 0.55, -0.2], [0, 1.55, 0.2], [2.2, 0.8, -0.2], [4.4, 0.6, 0.2], [6.6, 1.3, 0], [9, 0.4, -1],
].map(([x, y, z]) => new THREE.Vector3(x, y, z));

/** Rim light only: reads as clear glass over any background and costs one draw call. */
const GLASS = {
  transparent: true,
  depthWrite: false,
  vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 p = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-p.xyz); gl_Position = projectionMatrix * p; }`,
  fragmentShader: `varying vec3 vN; varying vec3 vV; void main(){ vec3 n = normalize(vN); float f = pow(1.0 - max(dot(n, vV), 0.0), 2.4); float spec = pow(max(dot(reflect(-normalize(vec3(0.5,0.9,0.7)), n), vV), 0.0), 38.0); float low = pow(max(dot(reflect(-normalize(vec3(-0.5,-0.8,0.4)), n), vV), 0.0), 14.0) * 0.35; vec3 c = mix(vec3(0.85,1.0,0.96), vec3(1.0), spec); gl_FragColor = vec4(c, clamp(0.07 + f * 0.75 + spec + low, 0.0, 1.0)); }`,
};

function Thread({ still }: { still: boolean }) {
  const group = useRef<THREE.Group>(null);
  const runner = useRef<THREE.Mesh>(null);
  const curve = useMemo(() => new THREE.CatmullRomCurve3(POINTS, false, "catmullrom", 0.5), []);
  const tube = useMemo(() => new THREE.TubeGeometry(curve, 240, 0.075, 14, false), [curve]);
  const beads = [POINTS[2], POINTS[4], POINTS[6]];

  useFrame((state, delta) => {
    if (still) return;
    const t = (state.clock.elapsedTime * 0.08) % 1;
    runner.current?.position.copy(curve.getPointAt(t));
    if (group.current) {
      const k = Math.min(1, delta * 2.5);
      group.current.rotation.y += (state.pointer.x * 0.08 - group.current.rotation.y) * k;
      group.current.rotation.x += (-state.pointer.y * 0.06 - group.current.rotation.x) * k;
    }
  });

  return (
    <group ref={group}>
      <mesh geometry={tube}>
        <meshStandardMaterial color="#ff7a2a" roughness={0.3} metalness={0.1} emissive="#b43a00" emissiveIntensity={0.35} />
      </mesh>
      {beads.map((p, i) => (
        <group key={i} position={p}>
          <mesh>
            <sphereGeometry args={[0.2, 32, 32]} />
            <meshStandardMaterial color="#ff8f45" roughness={0.25} emissive="#c24a08" emissiveIntensity={0.5} />
          </mesh>
          <mesh renderOrder={2}>
            <sphereGeometry args={[0.58, 48, 48]} />
            <shaderMaterial {...GLASS} />
          </mesh>
        </group>
      ))}
      <mesh ref={runner} position={POINTS[0]}>
        <sphereGeometry args={[0.14, 24, 24]} />
        <meshBasicMaterial color="#fff4ea" />
      </mesh>
    </group>
  );
}

export default function ThreadScene({ active }: { active: boolean }) {
  return (
    <Canvas dpr={[1, 1.5]} frameloop={active ? "always" : "never"} camera={{ position: [0, 0, 7.4], fov: 38 }} gl={{ alpha: true, antialias: true, powerPreference: "low-power" }} style={{ pointerEvents: "none" }} aria-hidden="true">
      <ambientLight intensity={1.1} />
      <directionalLight position={[3, 5, 4]} intensity={2.2} />
      <directionalLight position={[-4, -2, 3]} intensity={0.8} color="#bfe9dd" />
      <Thread still={!active} />
    </Canvas>
  );
}
