import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Compass, Eye, Lock, Menu, Moon, Sun, UserCheck, X } from 'lucide-react';
import { getAdminToken, getAdminUser } from '../lib/api';
import { useSeniorMode } from '../lib/locationStore';
import { useVisualTheme } from '../lib/themeStore';

interface NavbarProps {
  variant?: 'dark' | 'light';
}

export const Navbar: React.FC<NavbarProps> = ({ variant = 'dark' }) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { isCyber, toggleTheme } = useVisualTheme();
  const isDark = variant === 'dark' || isCyber;
  const { seniorMode, toggleSeniorMode } = useSeniorMode();
  const token = getAdminToken();
  const studioUser = token ? getAdminUser() : null;

  return (
    <header
      className={`sticky top-0 z-40 safe-top-header transition-colors ${
        isDark
          ? 'bg-[#070B18] sm:bg-[#070B18]/90 sm:backdrop-blur-xl border-b border-white/[0.08] text-white'
          : 'bg-white sm:bg-white/95 sm:backdrop-blur-xl border-b border-slate-200/80 text-slate-900'
      }`}
    >
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 px-4 sm:px-6 lg:px-8">
        {/* Brand */}
        <Link to="/" className="flex items-center gap-2.5 group shrink-0">
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 via-sky-500 to-indigo-600 text-white shadow-lg shadow-cyan-500/25 ring-1 ring-white/20 transition-transform group-hover:scale-105">
            <Compass className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <span
              className={`font-display text-lg font-extrabold tracking-tight block leading-tight ${
                isDark ? 'text-white' : 'text-slate-950'
              }`}
            >
              Navigator
            </span>
            <p
              className={`hidden text-[11px] sm:block whitespace-nowrap ${
                isDark ? 'text-slate-400' : 'text-slate-500'
              }`}
            >
              Indoor Maps &amp; Directions
            </p>
          </div>
        </Link>

        {/* Desktop Nav */}
        <nav className="hidden lg:flex items-center gap-1">
          <Link
            to="/venues"
            className={`whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
              isDark
                ? 'text-slate-200 hover:bg-white/[0.06] hover:text-white'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            Buildings
          </Link>
          <a
            href="/#how-it-works"
            className={`whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              isDark
                ? 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            How It Works
          </a>
          <Link
            to="/admin/map-editor"
            className={`whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              isDark
                ? 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            Add / Edit Map
          </Link>
        </nav>

        {/* Actions */}
        <div className="hidden lg:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            title={isCyber ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold whitespace-nowrap transition ${
              isCyber
                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-500/30'
                : isDark
                  ? 'bg-white/[0.07] text-slate-300 ring-1 ring-white/15 hover:bg-white/[0.12]'
                  : 'bg-slate-100 text-slate-700 ring-1 ring-slate-200 hover:bg-slate-200/70'
            }`}
          >
            {isCyber ? <Sun className="h-3.5 w-3.5 text-amber-300" /> : <Moon className="h-3.5 w-3.5 text-cyan-400" />}
            <span>{isCyber ? 'Light' : 'Dark'}</span>
          </button>

          <button
            type="button"
            onClick={toggleSeniorMode}
            title="Toggle Larger Text"
            className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-2 text-xs font-bold whitespace-nowrap transition ${
              seniorMode
                ? 'bg-amber-400 text-slate-950 shadow-sm'
                : isDark
                  ? 'bg-white/[0.07] text-slate-300 ring-1 ring-white/15 hover:bg-white/[0.12]'
                  : 'bg-slate-100 text-slate-700 ring-1 ring-slate-200 hover:bg-slate-200/70'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            Aa+
          </button>

          <Link
            to={studioUser ? '/admin/map-editor' : '/admin/login'}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap transition ${
              isDark
                ? 'bg-white/[0.07] text-slate-200 ring-1 ring-white/15 hover:bg-white/[0.12] hover:text-white'
                : 'bg-slate-100 text-slate-700 ring-1 ring-slate-200 hover:bg-slate-200/70 hover:text-slate-900'
            }`}
          >
            {studioUser ? (
              <>
                <UserCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="max-w-[120px] truncate">Admin ({studioUser.name})</span>
              </>
            ) : (
              <>
                <Lock className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                Admin Login
              </>
            )}
          </Link>

          <Link
            to="/venues"
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 px-3.5 py-2 text-xs font-bold text-white whitespace-nowrap shadow-md shadow-cyan-500/20 hover:from-cyan-400 hover:to-indigo-500 transition"
          >
            <Building2 className="h-3.5 w-3.5 shrink-0" />
            Choose Building
          </Link>
        </div>

        {/* Mobile / Tablet Menu Toggle */}
        <div className="flex items-center gap-1.5 lg:hidden">
          <button
            type="button"
            onClick={toggleTheme}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-xl transition ${
              isCyber
                ? 'bg-cyan-500/20 text-amber-300 ring-1 ring-cyan-400/40'
                : isDark
                  ? 'bg-white/10 text-cyan-300'
                  : 'bg-slate-100 text-slate-700'
            }`}
            title={isCyber ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label="Toggle theme"
          >
            {isCyber ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={toggleSeniorMode}
            className={`inline-flex min-h-[40px] min-w-[44px] items-center justify-center rounded-xl px-3 text-xs font-extrabold transition ${
              seniorMode
                ? 'bg-amber-400 text-slate-950'
                : isDark
                  ? 'bg-white/10 text-slate-200'
                  : 'bg-slate-100 text-slate-700'
            }`}
            title="Larger Text Mode"
          >
            Aa+
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-xl transition ${
              isDark ? 'text-slate-200 bg-white/10 hover:bg-white/15' : 'text-slate-700 bg-slate-100 hover:bg-slate-200'
            }`}
            aria-label="Toggle Menu"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div
          className={`lg:hidden border-t px-4 py-4 space-y-2 ${
            isDark
              ? 'border-white/10 bg-[#070B18] text-white'
              : 'border-slate-200 bg-white text-slate-900'
          }`}
        >
          <Link
            to="/venues"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-xl px-3.5 py-2.5 text-sm font-bold bg-cyan-500/15 text-cyan-300"
          >
            Choose a Building
          </Link>
          <a
            href="/#how-it-works"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-xl px-3.5 py-2.5 text-sm font-medium opacity-85 hover:opacity-100"
          >
            How It Works
          </a>
          <Link
            to="/admin/map-editor"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-xl px-3.5 py-2.5 text-sm font-medium opacity-85 hover:opacity-100"
          >
            Add or Edit a Building Map
          </Link>
          <div className="pt-2">
            <Link
              to={studioUser ? '/admin/map-editor' : '/admin/login'}
              onClick={() => setMobileOpen(false)}
              className="flex min-h-[44px] w-full items-center justify-center text-center rounded-xl px-3 py-2.5 text-xs font-bold ring-1 ring-slate-400/35"
            >
              {studioUser ? `Open Admin (${studioUser.name})` : 'Admin Login / Sign Up'}
            </Link>
          </div>
        </div>
      )}
    </header>
  );
};
