"use client";

// PACTERRA ORBIT ENGINE — 3D settlement visualization.
// Central settlement core, orbiting commercial participants, obligation nodes
// and animated transaction pathways. Visual state connects to REAL application
// data: funded agreements illuminate their orbit; verified obligations glow;
// released settlements emit travelling light along the transaction path.
//
// Quality tiers: full orbit (desktop WebGL) → static frame (mobile / reduced
// motion / WebGL failure). Loaded lazily and client-only.

import React, { useMemo, useRef, useEffect, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";

export interface OrbitData {
  participants: { id: string; label: string; kind: string }[];
  fundedCount: number;
  verifiedCount: number;
  releasedCount: number;
  disputedCount: number;
}

function Core({ intensity }: { intensity: number }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (ref.current) {
      const t = clock.getElapsedTime();
      ref.current.rotation.y = t * 0.24;
      ref.current.rotation.x = Math.sin(t * 0.4) * 0.12;
    }
  });
  return (
    <group>
      <mesh ref={ref}>
        <icosahedronGeometry args={[1.05, 2]} />
        <meshStandardMaterial
          color="#12233B"
          emissive={new THREE.Color("#45E4FF")}
          emissiveIntensity={0.5 + intensity * 0.5}
          wireframe
        />
      </mesh>
      <mesh>
        <sphereGeometry args={[0.72, 32, 32]} />
        <meshStandardMaterial color="#0C1220" emissive={new THREE.Color("#27D7B0")} emissiveIntensity={0.35 + intensity * 0.6} />
      </mesh>
      <pointLight position={[0, 0, 0]} intensity={intensity * 8 + 4} color="#45E4FF" distance={12} />
    </group>
  );
}

function OrbitRing({ radius, tilt, color, dashes }: { radius: number; tilt: number; color: string; dashes?: boolean }) {
  const points = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    return new THREE.CatmullRomCurve3(pts).getPoints(96);
  }, [radius]);
  const geo = useMemo(() => new THREE.BufferGeometry().setFromPoints(points), [points]);
  return (
    <group rotation={[tilt, 0, 0]}>
      <primitive object={new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: dashes ? 0.35 : 0.2 }))} />
    </group>
  );
}

function ParticipantNode({
  radius, angle0, speed, color, size, active,
}: {
  radius: number; angle0: number; speed: number; color: string; size: number; active: boolean;
}) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (ref.current) {
      const t = clock.getElapsedTime();
      const a = angle0 + t * speed;
      ref.current.position.set(Math.cos(a) * radius, Math.sin(a * 0.9) * radius * 0.18, Math.sin(a) * radius);
    }
  });
  return (
    <group ref={ref}>
      <mesh>
        <sphereGeometry args={[size, 20, 20]} />
        <meshStandardMaterial color="#0C1220" emissive={new THREE.Color(color)} emissiveIntensity={active ? 1.6 : 0.7} />
      </mesh>
      {active && <pointLight intensity={2} color={color} distance={4} />}
    </group>
  );
}

function TransactionPath({ progress }: { progress: number }) {
  const curve = useMemo(
    () =>
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(-5.2, 0.6, 2.2),
        new THREE.Vector3(-2.4, 1.4, 0.8),
        new THREE.Vector3(0, 0.4, 0),
        new THREE.Vector3(2.6, -1.0, -1.2),
        new THREE.Vector3(5.0, 0.4, 1.6),
      ]),
    []
  );
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (ref.current) {
      const t = (clock.getElapsedTime() * 0.14) % 1;
      const p = curve.getPoint(t);
      ref.current.position.copy(p);
      ref.current.scale.setScalar(0.7 + Math.sin(clock.getElapsedTime() * 6) * 0.15);
    }
  });
  const lineGeo = useMemo(() => new THREE.BufferGeometry().setFromPoints(curve.getPoints(80)), [curve]);
  return (
    <group>
      <primitive object={new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: "#27D7B0", transparent: true, opacity: progress > 0 ? 0.6 : 0.22 }))} />
      {progress > 0 && (
        <mesh ref={ref}>
          <sphereGeometry args={[0.11, 12, 12]} />
          <meshStandardMaterial color="#27D7B0" emissive={new THREE.Color("#27D7B0")} emissiveIntensity={3} />
        </mesh>
      )}
    </group>
  );
}

function Scene({ data, quality }: { data: OrbitData; quality: "full" | "reduced" }) {
  const intensity = Math.min(1, data.fundedCount * 0.25 + data.releasedCount * 0.2 + data.verifiedCount * 0.1);
  const participants = data.participants.slice(0, quality === "full" ? 6 : 3);
  return (
    <>
      <ambientLight intensity={0.5} />
      <directionalLight position={[6, 8, 4]} intensity={0.6} />
      <Core intensity={intensity} />
      <OrbitRing radius={2.6} tilt={0.5} color="#45E4FF" dashes />
      <OrbitRing radius={3.8} tilt={-0.35} color="#9B83FF" dashes />
      <OrbitRing radius={5.0} tilt={0.15} color="#26344B" />
      {participants.map((p, i) => (
        <ParticipantNode
          key={p.id}
          radius={2.6 + (i % 3) * 1.2}
          angle0={(i / Math.max(1, participants.length)) * Math.PI * 2}
          speed={0.22 + i * 0.04}
          color={p.kind === "SUPPLIER" ? "#27D7B0" : p.kind === "VERIFIER" ? "#9B83FF" : "#45E4FF"}
          size={0.16 + (i % 2) * 0.05}
          active={i < data.fundedCount}
        />
      ))}
      <TransactionPath progress={data.releasedCount} />
    </>
  );
}

export default function OrbitEngine({ data, height = 300 }: { data: OrbitData; height?: number }) {
  const [mode, setMode] = useState<"webgl" | "static" | "loading">("loading");

  useEffect(() => {
    try {
      const canvas = document.createElement("canvas");
      const ok = !!(canvas.getContext("webgl") || canvas.getContext("experimental-webgl"));
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const smallScreen = window.innerWidth < 640;
      setMode(ok && !reduced && !smallScreen ? "webgl" : "static");
    } catch {
      setMode("static");
    }
  }, []);

  if (mode === "loading") return <div className="skeleton w-full" style={{ height }} />;

  if (mode === "static") {
    // Quality-tier fallback: static orbital frame with live state annotation.
    return (
      <div className="orbit-frame w-full flex items-center justify-center" style={{ height }}>
        <div className="text-center">
          <div className="relative mx-auto w-36 h-36">
            <div className="absolute inset-0 rounded-full border border-[rgba(69,228,255,0.25)]" />
            <div className="absolute inset-3 rounded-full border border-[rgba(155,131,255,0.25)] rotate-45" />
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="w-12 h-12 rounded-full bg-[#12233B] border border-[#45E4FF] shadow-[0_0_24px_rgba(69,228,255,0.4)]" />
            </div>
            <div className="absolute -top-1 left-1/2 w-2.5 h-2.5 rounded-full bg-[#27D7B0] shadow-[0_0_10px_#27D7B0]" />
            <div className="absolute bottom-2 -right-1 w-2.5 h-2.5 rounded-full bg-[#9B83FF] shadow-[0_0_10px_#9B83FF]" />
          </div>
          <p className="mt-4 text-[11.5px] text-[#7C8DB0]">
            Settlement core · {data.fundedCount} funded orbits · {data.releasedCount} settled pathways
          </p>
          <p className="mt-1 text-[10.5px] text-[#55648A]">Static quality tier (mobile, reduced motion or WebGL unavailable)</p>
        </div>
      </div>
    );
  }

  return (
    <div className="orbit-frame w-full" style={{ height }}>
      <Canvas camera={{ position: [0, 6.5, 10.5], fov: 46 }} dpr={[1, 1.75]} gl={{ antialias: true, alpha: true }}>
        <Scene data={data} quality="full" />
      </Canvas>
      <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between pointer-events-none">
        <span className="text-[10.5px] text-[#55648A] mono">ORBIT ENGINE · LIVE STATE</span>
        <span className="text-[10.5px] text-[#55648A] mono">
          {data.fundedCount} funded · {data.verifiedCount} verified · {data.releasedCount} released · {data.disputedCount} disputed
        </span>
      </div>
    </div>
  );
}
