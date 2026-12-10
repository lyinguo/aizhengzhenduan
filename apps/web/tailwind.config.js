/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        sand: {
          50: '#FBFAF6',
          100: '#F5F4ED',
          200: '#EBE8DC',
          300: '#DCD7C6',
          400: '#C4BEAA',
        },
        ink: {
          DEFAULT: '#132823',
          700: '#1E3A33',
          500: '#3D5A52',
          400: '#6B827B',
          300: '#93A6A0',
        },
        pine: {
          DEFAULT: '#166659',
          700: '#0F4E43',
          600: '#166659',
          500: '#1F7F6E',
          100: '#E3EFEA',
          50: '#F1F7F4',
        },
        coral: {
          DEFAULT: '#D9603F',
          600: '#C24E30',
          500: '#D9603F',
          100: '#FBE8E1',
        },
        canvas: '#141B20',
        teal: '#20B8AE',
      },
      fontFamily: {
        sans: [
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei"',
          '"Noto Sans CJK SC"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: ['"JetBrains Mono"', '"SFMono-Regular"', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(19,40,35,0.06), 0 8px 24px rgba(19,40,35,0.06)',
        panel: '0 12px 40px rgba(19,40,35,0.12)',
      },
      borderRadius: {
        xl: '14px',
        '2xl': '20px',
      },
    },
  },
  plugins: [],
}
