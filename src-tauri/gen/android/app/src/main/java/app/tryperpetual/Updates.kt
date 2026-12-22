package app.tryperpetual

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import org.json.JSONObject

@InvokeArg
class CheckArgs {
  /** Where latest.json is. */
  lateinit var address: String

  /** Whether the person asked, and did not just open the app. */
  var asked: Boolean = false
}

/**
 * The app updates itself. A newer version is downloaded while the person writes and goes in once they
 * leave the app. Android asks once whether the app may install updates; before version 12 it asks
 * about each one. It refuses a file not signed with the key of the app that is installed.
 */
@TauriPlugin
class Updates(private val activity: Activity) : Plugin(activity) {
  private class Ready(val version: String, val file: File)

  private val main = Handler(Looper.getMainLooper())
  private val folder = File(activity.cacheDir, "updates")
  @Volatile private var ready: Ready? = null
  @Volatile private var installing = false

  /** The person went to the system's settings to allow updates: they go in when they come back. */
  private var allowing = false

  private val asksNothing = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
  private val leaveInstalls = Runnable { if (ready != null && allowed() && asksNothing) putIn(null) }

  private fun allowed() =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

  override fun load(webView: WebView) {
    ContextCompat.registerReceiver(activity, result, IntentFilter(RESULT), ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  override fun onDestroy(activity: AppCompatActivity) {
    activity.unregisterReceiver(result)
  }

  /** Time for the notes to be written, and for whoever only looked at another app to come back. */
  override fun onStop(activity: AppCompatActivity) {
    main.postDelayed(leaveInstalls, 3000)
  }

  override fun onResume(activity: AppCompatActivity) {
    main.removeCallbacks(leaveInstalls)
    if (!allowing) return
    allowing = false
    if (ready != null && allowed()) putIn(null)
  }

  @Command
  fun check(invoke: Invoke) {
    val args = invoke.parseArgs(CheckArgs::class.java)
    thread {
      try {
        find(args)
        val found = ready?.let {
          JSObject().apply {
            put("version", it.version)
            put("on_quit", allowed() && asksNothing)
            put("allowed", allowed())
          }
        }
        invoke.resolve(JSObject().apply { put("ready", found ?: JSONObject.NULL) })
      } catch (e: IOException) {
        Log.w(TAG, "check", e)
        invoke.reject("Couldn't reach GitHub to look for a new version.")
      } catch (e: Exception) {
        Log.w(TAG, "check", e)
        invoke.reject("Couldn't read the new version: ${e.message}")
      }
    }
  }

  private fun find(args: CheckArgs) {
    val latest = JSONObject(open(args.address).inputStream.bufferedReader().use { it.readText() })
    val version = latest.getString("version")
    val processor = if (Build.SUPPORTED_ABIS[0] == "x86_64") "x86_64" else "aarch64"
    val address = latest.getJSONObject("platforms").optJSONObject("android-$processor")?.getString("url")
    if (address == null || !newer(version, installed())) {
      folder.deleteRecursively()
      return
    }
    if (ready?.version == version) return
    val network = activity.getSystemService(ConnectivityManager::class.java)
    if (!args.asked && network.isActiveNetworkMetered) return

    val file = File(folder, "$version.apk")
    folder.listFiles()?.filter { it != file }?.forEach { it.delete() }
    folder.mkdirs()
    if (!isNewerApp(file)) {
      val part = File(folder, "$version.part")
      open(address).inputStream.use { from -> part.outputStream().use { from.copyTo(it) } }
      part.renameTo(file)
      if (!isNewerApp(file)) {
        file.delete()
        throw IllegalStateException("the file isn't Perpetual $version")
      }
    }
    ready = Ready(version, file)
  }

  private fun open(address: String) =
    (URL(address).openConnection() as HttpURLConnection).apply {
      connectTimeout = 20_000
      readTimeout = 30_000
      if (responseCode != 200) throw IOException("$address: $responseCode")
    }

  private fun installed() = activity.packageManager.getPackageInfo(activity.packageName, 0).versionName ?: "0"

  private fun isNewerApp(file: File): Boolean {
    val app = activity.packageManager.getPackageArchiveInfo(file.path, 0) ?: return false
    return app.packageName == activity.packageName && newer(app.versionName ?: "0", installed())
  }

  private fun newer(a: String, b: String): Boolean {
    val (x, y) = listOf(a, b).map { v -> v.split(".").map { it.toIntOrNull() ?: 0 } }
    for (i in 0 until maxOf(x.size, y.size)) {
      val difference = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
      if (difference != 0) return difference > 0
    }
    return false
  }

  /** Puts the downloaded version in place now. The system closes the app to do it. */
  @Command
  fun install(invoke: Invoke) {
    if (ready == null) return invoke.resolve()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !allowed()) {
      allowing = true
      activity.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
      )
      return invoke.resolve()
    }
    putIn(invoke)
  }

  private fun putIn(invoke: Invoke?) {
    val file = ready?.file
    if (file == null || installing) {
      invoke?.resolve()
      return
    }
    installing = true
    thread {
      try {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(activity.packageName)
        params.setSize(file.length())
        if (asksNothing) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
          session.openWrite("perpetual.apk", 0, file.length()).use { to ->
            file.inputStream().use { it.copyTo(to) }
            session.fsync(to)
          }
          val changeable = if (asksNothing) PendingIntent.FLAG_MUTABLE else 0
          val answer = Intent(RESULT).setPackage(activity.packageName)
          val flags = PendingIntent.FLAG_UPDATE_CURRENT or changeable
          session.commit(PendingIntent.getBroadcast(activity, id, answer, flags).intentSender)
        }
        invoke?.resolve()
      } catch (e: Exception) {
        Log.w(TAG, "install", e)
        installing = false
        invoke?.reject("Couldn't install the new version: ${e.message}")
      }
    }
  }

  @Command
  fun forget(invoke: Invoke) {
    ready = null
    folder.deleteRecursively()
    invoke.resolve()
  }

  /** What the system says of an installation. When it goes well the app is closed before this. */
  private val result =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        installing = false
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
          IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
            ?.let { activity.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        } else {
          Log.w(TAG, "installation: $status ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
        }
      }
    }

  private companion object {
    const val TAG = "PerpetualUpdates"
    const val RESULT = "app.tryperpetual.UPDATE_RESULT"
  }
}
