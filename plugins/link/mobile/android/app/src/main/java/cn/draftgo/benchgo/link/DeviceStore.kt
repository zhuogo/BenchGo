package cn.draftgo.benchgo.link

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.security.MessageDigest
import java.util.Base64

data class Identity(val url: String, val pin: String, val code: String, val name: String, val token: String,
    val id: String = stableId(url, pin), val kind: String = "computer", val ssh: JSONObject? = null, val warning: String = "", val routes: JSONArray? = null, val alias: String = "", val hostId: String = "", val relayTarget: String = "", val groupId: String = "", val assetOwner: String = "", val publicUrl: String = "") {
    val hostKey: String get() = if (relayTarget.isEmpty()) "$url|$pin" else "$url|$pin|$relayTarget"
    fun toJson() = JSONObject().apply {
        put("url", url); put("pin", pin); put("code", code); put("name", name); put("token", token)
        if (routes != null) put("routes", routes)
        if (hostId.isNotEmpty()) put("hostId", hostId)
        if (relayTarget.isNotEmpty()) put("relayTarget", relayTarget)
        if (groupId.isNotEmpty()) put("groupId", groupId)
        if (alias.isNotBlank()) put("alias", alias)
        put("id", id); put("kind", kind); if (ssh != null) put("ssh", ssh); if (warning.isNotBlank()) put("warning", warning)
    }
    fun publicJson(status: String = "unknown") = JSONObject().apply {
        put("id", id); put("name", alias.ifBlank { name.ifBlank { if (kind == "ssh") ssh?.optString("host") ?: "服务器" else URI(url).host } })
        if (warning.isNotBlank()) put("warning", warning)
        if (hostId.isNotEmpty()) put("hostId", hostId)
        if (groupId.isNotEmpty()) put("groupMember", assetOwner.isEmpty())
        put("kind", kind); put("url", if (kind == "ssh") "ssh://" + ssh?.optString("host") else url); put("status", status)
    }
    companion object {
        fun parse(json: JSONObject): Identity {
            val url = json.optString("url").trim().trimEnd('/')
            val uri = URI(url)
            require(uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null && uri.query == null && uri.fragment == null && (uri.path.isNullOrEmpty() || uri.path == "/") && (uri.port == -1 || uri.port in 1..65535)) { "配对地址必须是 HTTPS 主机地址" }
            val pin = json.optString("pin").trim().removePrefix("sha256/")
            if (pin.isNotEmpty()) require(runCatching { Base64.getDecoder().decode(pin).size == 32 }.getOrDefault(false)) { "SPKI pin 无效" }
            val code = json.optString("code").trim()
            val token = json.optString("token").trim()
            val relayTarget = validateRelayTarget(json.optString("relayTarget"), pin)
            require(code.length <= 256 && token.length <= 4096) { "设备凭据无效" }
            val groupId = json.optString("groupId")
            require(code.isNotEmpty() || token.isNotEmpty() || groupId.isNotEmpty()) { "缺少配对码或设备令牌" }
            return Identity(url, pin, code, json.optString("name").take(128), token, json.optString("id").ifBlank { stableId(url, pin, relayTarget) }, json.optString("kind", "computer"), json.optJSONObject("ssh"), json.optString("warning"), json.optJSONArray("routes"), json.optString("alias").take(128), json.optString("hostId"), relayTarget, groupId)
        }
    }
}

internal fun stableId(url: String, pin: String, relayTarget: String = ""): String {
    val key = if (relayTarget.isEmpty()) "$url|$pin" else "$url|$pin|$relayTarget"
    return MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).take(16).joinToString("") { "%02x".format(it) }
}

/** The encrypted document migrates the original single identity without dropping its token. */
internal class IdentityStore(context: Context) {
    private val prefs = context.getSharedPreferences("link_identity", Context.MODE_PRIVATE)
    private val alias = "benchgo-link-identity"
    private val devices = linkedMapOf<String, Identity>()
    private var group: JSONObject? = null
    private var members = emptyList<Identity>()
    private var activeId = ""
    private var unreadable = false
    @Synchronized fun localName(): String {
        val saved = prefs.getString("localName", "").orEmpty().trim()
        if (saved.isNotBlank()) return saved
        val generated = "手机-" + java.security.SecureRandom().let { random -> (1..5).map { ('A'.code + random.nextInt(26)).toChar() }.joinToString("") }
        renameLocal(generated)
        return generated
    }
    @Synchronized fun renameLocal(name: String) {
        val value = name.trim()
        require(value.isNotBlank() && value.length <= 100 && value.none { it.isISOControl() }) { "设备名称须为 1–100 字" }
        check(prefs.edit().putString("localName", value).commit()) { "无法保存本机名称" }
    }
    init {
        val raw = prefs.getString("value", null)
        if (raw != null) {
            try {
                val value = JSONObject(decrypt(raw))
                if (value.has("devices")) {
                    val list = value.getJSONArray("devices")
                    for (i in 0 until list.length()) { val device = Identity.parse(list.getJSONObject(i)); devices[device.id] = device }
                    activeId = value.optString("activeId")
                    group = value.optJSONObject("group")
                    members = group?.let(::groupHosts).orEmpty()
                } else { val legacy = Identity.parse(value); devices[legacy.id] = legacy; activeId = legacy.id; persist() }
            } catch (_: Exception) { unreadable = true }
        }
    }
    @Synchronized fun read(): Identity? = get(activeId)
    private fun withSshRoute(member: Identity): Identity {
        val ssh = devices[member.id]?.takeIf { it.kind == "ssh" && it.groupId == member.groupId } ?: return member
        return ssh.copy(name = member.name, routes = member.routes, publicUrl = member.publicUrl)
    }
    @Synchronized fun get(id: String): Identity? = members.find { it.id == id }?.let(::withSshRoute) ?: groupAsset(id)
        ?: devices[id]?.takeIf { it.groupId.isEmpty() }
    @Synchronized fun all(): List<Identity> = members.map(::withSshRoute) + devices.values.filter { saved ->
        saved.groupId.isEmpty() && members.none { it.hostId == saved.hostId }
    }
    @Synchronized fun group(): JSONObject? = group
    @Synchronized fun groupAsset(id: String): Identity? {
        if (!id.startsWith("asset-")) return null
        val assets = group?.optJSONArray("assets") ?: return null
        for (index in 0 until assets.length()) {
            val row = assets.getJSONObject(index)
            if (row.getString("id") == id && (row.getString("kind") == "computer" || !row.isNull("hostId"))) {
                val owner = members.find { it.id == row.getString("ownerId") } ?: return null
                return owner.copy(id = id, name = row.getString("name"), assetOwner = owner.id,
                    hostId = if (row.isNull("hostId")) "" else row.getString("hostId"))
            }
        }
        return null
    }
    @Synchronized fun saveGroup(value: JSONObject?, expected: JSONObject? = group): List<String> {
        if (expected !== group) return emptyList()
        require(!unreadable) { "设备凭据无法解密，已保留原有数据" }
        if (value?.toString() == group?.toString()) return emptyList()
        val previous = group
        val previousMembers = members
        val previousActive = activeId
        val nextMembers = value?.let(::groupHosts).orEmpty()
        val before = previousMembers.map { it.id } + assetIds(previous)
        val nextGroupId = value?.optString("groupId")
        val nextHostIds = nextMembers.map { it.hostId }.toSet()
        val retired = devices.filterValues { it.groupId.isNotEmpty() && (it.groupId != nextGroupId || it.hostId !in nextHostIds) }
        devices.keys.removeAll(retired.keys)
        group = value
        members = nextMembers
        val removed = before - (members.map { it.id } + assetIds(group)).toSet()
        if (activeId in removed) activeId = ""
        try { persist() } catch (error: Exception) {
            devices.putAll(retired); group = previous; members = previousMembers; activeId = previousActive; throw error
        }
        return removed
    }
    private fun assetIds(directory: JSONObject?): List<String> {
        val assets = directory?.optJSONArray("assets") ?: return emptyList()
        return (0 until assets.length()).map { assets.getJSONObject(it).getString("id") }
    }
    @Synchronized fun selectedId(): String = activeId
    @Synchronized fun refreshConnection(identity: Identity, name: String, routes: JSONArray?, hostId: String) {
        val saved = devices[identity.id] ?: return
        if (saved.token != identity.token || saved.hostKey != identity.hostKey) return
        val next = saved.copy(name = name.ifBlank { saved.name }, routes = routes ?: saved.routes, hostId = hostId.ifBlank { saved.hostId })
        if (next.name != saved.name || next.hostId != saved.hostId || next.routes.toString() != saved.routes.toString()) write(next, false)
    }
    @Synchronized fun write(identity: Identity, select: Boolean = true) {
        require(!unreadable) { "设备凭据无法解密，请检查系统密钥；已保留原有数据" }
        require(identity.token.isNotEmpty() || members.any { it.hostId == identity.hostId && it.groupId == identity.groupId }) { "仅保存已授权设备" }
        val previous = devices[identity.id]; val previousActive = activeId
        devices[identity.id] = identity.copy(code = "")
        if (select) activeId = identity.id
        try { persist() } catch (error: Exception) { if (previous == null) devices.remove(identity.id) else devices[identity.id] = previous; activeId = previousActive; throw error }
    }
    @Synchronized fun select(id: String): Identity {
        require(!unreadable) { "设备凭据无法解密；已保留原有数据" }
        val device = get(id) ?: error("设备不存在")
        val before = activeId; activeId = id
        try { persist() } catch (error: Exception) { activeId = before; throw error }; return device
    }
    @Synchronized fun remove(id: String) {
        require(!unreadable) { "设备凭据无法解密；已保留原有数据" }
        val before = devices.remove(id) ?: return
        val previousActive = activeId; if (activeId == id) activeId = ""
        try { persist() } catch (error: Exception) { devices[id] = before; activeId = previousActive; throw error }
    }
    private fun key(create: Boolean): javax.crypto.SecretKey {
        val keys = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (keys.containsAlias(alias)) return keys.getKey(alias, null) as javax.crypto.SecretKey
        require(create) { "设备密钥不可用" }
        val generator = javax.crypto.KeyGenerator.getInstance("AES", "AndroidKeyStore")
        generator.init(android.security.keystore.KeyGenParameterSpec.Builder(alias, android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return generator.generateKey()
    }
    private fun decrypt(raw: String): String {
        val bytes = Base64.getDecoder().decode(raw); require(bytes.size > 28)
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply { init(javax.crypto.Cipher.DECRYPT_MODE, key(false), javax.crypto.spec.GCMParameterSpec(128, bytes.copyOfRange(0, 12))) }
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)))
    }
    private fun persist() {
        val value = JSONObject().put("version", 2).put("activeId", activeId).put("devices", JSONArray(devices.values.map { it.toJson() }))
        if (group != null) value.put("group", group)
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply { init(javax.crypto.Cipher.ENCRYPT_MODE, key(true)) }
        val encoded = Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(value.toString().toByteArray()))
        check(prefs.edit().putString("value", encoded).commit()) { "无法保存设备连接" }
    }
}
