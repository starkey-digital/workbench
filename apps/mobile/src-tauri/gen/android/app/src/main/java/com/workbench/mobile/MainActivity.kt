package com.workbench.mobile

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

  /** The bars take the app's header colour (`--wb-rail`, in colors.xml) for its theme. */
  private fun applySystemBars(dark: Boolean) {
    val color = getColor(if (dark) R.color.wb_rail else R.color.wb_rail_light)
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
