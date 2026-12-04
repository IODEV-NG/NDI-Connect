/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: "#3b82f6",
          dark: "#2563eb",
        },
        surface: {
          DEFAULT: "#1e293b",
          dark: "#0f172a",
        },
      },
    },
  },
  plugins: [],
};