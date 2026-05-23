import React from "react";

export default function LoadingScreen() {
  return (
    <div style={{ height: "100vh", width: "100vw", display: "flex", alignItems: "center", justifyContent: "center", background: "#f8fafc", color: "#0f172a", fontFamily: "sans-serif" }}>
      <div>
        <h2 style={{ fontSize: "24px", fontWeight: "bold" }}>Loading EduAuto...</h2>
        <p>Please wait while we prepare your dashboard.</p>
      </div>
    </div>
  );
}
