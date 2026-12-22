package app.tryperpetual

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var page: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    page = webView
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // The page stays clear of the clock, the navigation bar and the keyboard. It is done here, since
    // older WebViews don't tell the page how much room those take.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val taken = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      view.setPadding(taken.left, taken.top, taken.right, taken.bottom)
      WindowInsetsCompat.CONSUMED
    }
    // Back asks the page first (goBack in main.ts). It is set here, before the page loads, so that a
    // page that is still starting never leaves back to Android, which would close the app. With
    // nothing to go back to the app is put away, still running: it saves, and an update can go in.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val web = page
        if (web == null) moveTaskToBack(true)
        else web.evaluateJavascript("!!(window.perpetualBack && window.perpetualBack())") { done ->
          if (done != "true") moveTaskToBack(true)
        }
      }
    })
  }
}
