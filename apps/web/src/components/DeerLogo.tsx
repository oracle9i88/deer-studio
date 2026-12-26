import React from "react";

/** Bespoke geometric Antler × Camera-Aperture mark for Deer Studio. */
export const DeerLogo: React.FC<{ size?: number }> = ({ size = 24 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 28 28"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect x="1.5" y="1.5" width="25" height="25" rx="7" fill="#161D1A" stroke="#2D3A34" strokeWidth="1.5" />
    {/* Minimalist geometric antlers forming an upper cinema frame */}
    <path
      d="M14 14.5V21M14 14.5L9.5 10.5M9.5 10.5L7.5 6.5M9.5 10.5L6.5 11.5M14 14.5L18.5 10.5M18.5 10.5L20.5 6.5M18.5 10.5L21.5 11.5"
      stroke="#DF9E42"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    {/* Aperture focal point */}
    <circle cx="14" cy="14.5" r="2.2" fill="#F1F4F2" />
  </svg>
);
