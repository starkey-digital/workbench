package com.workbench.mobile

import android.graphics.Color
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.WindowCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    applySystemBars(dark = true)
  }

  // The page's theme is its own setting (dark by default), not the system's, so it tells us
  // which colours to give the status and navigation bars.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(SystemBars(), "WorkbenchSystemBars")
  }

  /** The bars take the app's header colour (`--wb-rail`) for its theme. */
  private fun applySystemBars(dark: Boolean) {
    val color = Color.parseColor(if (dark) "#0a0c10" else "#e8ebef")
    window.statusBarColor = color
    window.navigationBarColor = color
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = !dark
      isAppearanceLightNavigationBars = !dark
    }
  }

  private inner class SystemBars {
    @JavascriptInterface
    fun setDark(dark: Boolean) {
      runOnUiThread { applySystemBars(dark) }
    }
  }
}
