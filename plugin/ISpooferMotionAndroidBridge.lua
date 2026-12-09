-- ISpooferMotion Android Bridge (MVP)
-- Exchanges user-provided ID mappings with the Android companion over HTTPS.
-- No auto-apply: the Studio user must review the received batch and press Apply.

local HttpService = game:GetService("HttpService")
local ChangeHistoryService = game:GetService("ChangeHistoryService")

local toolbar = plugin:CreateToolbar("ISpooferMotion")
local openButton = toolbar:CreateButton("Android Bridge", "Connect to the ISpooferMotion Android companion", "")
openButton.ClickableWhenViewportHidden = true

local widgetInfo = DockWidgetPluginGuiInfo.new(
	Enum.InitialDockState.Float,
	false,
	false,
	390,
	650,
	340,
	620
)
local widget = plugin:CreateDockWidgetPluginGui("ISpooferMotionAndroidBridge", widgetInfo)
widget.Title = "ISpooferMotion Android Bridge"

local palette = {
	bg = Color3.fromRGB(14, 20, 18),
	panel = Color3.fromRGB(22, 31, 28),
	border = Color3.fromRGB(47, 65, 58),
	text = Color3.fromRGB(239, 247, 242),
	muted = Color3.fromRGB(157, 176, 165),
	mint = Color3.fromRGB(120, 228, 190),
	red = Color3.fromRGB(240, 143, 131),
}

local KNOWN_ASSET_PROPERTIES = {
	Animation = { "AnimationId" },
	Sound = { "SoundId", "AudioContent" },
	AudioPlayer = { "Asset", "AssetId", "AudioContent" },
	Decal = { "Texture" },
	Texture = { "Texture" },
	ImageLabel = { "Image" },
	ImageButton = { "Image", "HoverImage", "PressedImage" },
	MeshPart = { "MeshId", "TextureID" },
	SpecialMesh = { "MeshId", "TextureId" },
	Shirt = { "ShirtTemplate" },
	Pants = { "PantsTemplate" },
	ShirtGraphic = { "Graphic" },
	SurfaceAppearance = { "ColorMap", "MetalnessMap", "NormalMap", "RoughnessMap" },
	VideoFrame = { "Video" },
	ParticleEmitter = { "Texture" },
	Beam = { "Texture" },
	Trail = { "Texture" },
	Sky = { "SkyboxBk", "SkyboxDn", "SkyboxFt", "SkyboxLf", "SkyboxRt", "SkyboxUp" },
}

local HUMANOID_DESCRIPTION_ANIMATION_PROPERTIES = {
	"ClimbAnimation", "FallAnimation", "IdleAnimation", "JumpAnimation",
	"MoodAnimation", "RunAnimation", "SwimAnimation", "WalkAnimation",
}

local IGNORED_ROOTS = {
	CoreGui = true, CorePackages = true, PluginGuiService = true,
	RobloxPluginGuiService = true, ScriptEditorService = true,
	ChangeHistoryService = true, Selection = true,
}

local root = Instance.new("Frame")
root.Name = "Root"
root.BackgroundColor3 = palette.bg
root.BorderSizePixel = 0
root.Size = UDim2.fromScale(1, 1)
root.Parent = widget

local function makeLabel(parent, text, position, size, fontSize, color, font)
	local label = Instance.new("TextLabel")
	label.BackgroundTransparency = 1
	label.Position = position
	label.Size = size
	label.Font = font or Enum.Font.Gotham
	label.Text = text
	label.TextColor3 = color or palette.text
	label.TextSize = fontSize or 14
	label.TextWrapped = true
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.TextYAlignment = Enum.TextYAlignment.Center
	label.Parent = parent
	return label
end

local function makeInput(parent, placeholder, position, size, multiline)
	local input = Instance.new("TextBox")
	input.BackgroundColor3 = palette.panel
	input.BorderColor3 = palette.border
	input.ClearTextOnFocus = false
	input.Font = Enum.Font.Code
	input.PlaceholderColor3 = palette.muted
	input.PlaceholderText = placeholder
	input.Position = position
	input.Size = size
	input.Text = ""
	input.TextColor3 = palette.text
	input.TextSize = 14
	input.TextWrapped = multiline == true
	input.TextXAlignment = Enum.TextXAlignment.Left
	input.TextYAlignment = multiline and Enum.TextYAlignment.Top or Enum.TextYAlignment.Center
	input.MultiLine = multiline == true
	input.Parent = parent
	return input
end

local function makeButton(parent, text, position, size, primary)
	local button = Instance.new("TextButton")
	button.BackgroundColor3 = primary and palette.mint or palette.panel
	button.BorderColor3 = primary and palette.mint or palette.border
	button.Font = Enum.Font.GothamSemibold
	button.Position = position
	button.Size = size
	button.Text = text
	button.TextColor3 = primary and palette.bg or palette.text
	button.TextSize = 14
	button.AutoButtonColor = true
	button.Parent = parent
	return button
end

local title = makeLabel(root, "Hubungkan ke aplikasi Android", UDim2.fromOffset(18, 14), UDim2.new(1, -36, 0, 28), 18, palette.text, Enum.Font.GothamBold)
local subtitle = makeLabel(root, "Pindai Animasi + Audio • pairing HTTPS • persetujuan sebelum perubahan", UDim2.fromOffset(18, 45), UDim2.new(1, -36, 0, 34), 12, palette.muted)

makeLabel(root, "ALAMAT SERVER HTTPS", UDim2.fromOffset(18, 86), UDim2.new(1, -36, 0, 20), 11, palette.mint, Enum.Font.GothamBold)
local serverInput = makeInput(root, "https://alamat-server-publik", UDim2.fromOffset(18, 108), UDim2.new(1, -36, 0, 38), false)
makeLabel(root, "Masukkan kode yang tampil pada aplikasi Android", UDim2.fromOffset(18, 158), UDim2.new(1, -36, 0, 22), 12, palette.muted)
local codeInput = makeInput(root, "16 karakter", UDim2.fromOffset(18, 183), UDim2.new(1, -36, 0, 42), false)
local pairButton = makeButton(root, "Pasangkan", UDim2.fromOffset(18, 239), UDim2.new(0.5, -23, 0, 38), true)
local fetchButton = makeButton(root, "Ambil mapping", UDim2.new(0.5, 5, 0, 239), UDim2.new(0.5, -23, 0, 38), false)
local scanButton = makeButton(root, "Pindai Animasi + Audio → Android", UDim2.fromOffset(18, 286), UDim2.new(1, -36, 0, 38), false)
local statusLabel = makeLabel(root, "Belum terhubung. Buka aplikasi Android lalu buat kode pairing.", UDim2.fromOffset(18, 331), UDim2.new(1, -36, 0, 42), 12, palette.muted)
makeLabel(root, "PRATINJAU MAPPING / HASIL SCAN ANIMASI + AUDIO", UDim2.fromOffset(18, 379), UDim2.new(1, -36, 0, 18), 11, palette.mint, Enum.Font.GothamBold)
local preview = makeInput(root, "Mapping tertunda atau kandidat Animasi + Audio akan muncul di sini.", UDim2.fromOffset(18, 401), UDim2.new(1, -36, 0, 112), true)
preview.TextEditable = false
local applyButton = makeButton(root, "Terapkan ke proyek terbuka", UDim2.fromOffset(18, 527), UDim2.new(1, -36, 0, 42), true)
applyButton.Active = false
applyButton.AutoButtonColor = false
local safetyNote = makeLabel(root, "Pindai hanya mengirim ID/nama/tipe/Place ID. Periksa mapping sebelum apply; Studio mengubah proyek lokal setelah konfirmasi.", UDim2.fromOffset(18, 575), UDim2.new(1, -36, 0, 44), 11, palette.muted)

local activeSessionId = nil
local activeToken = nil
local currentBatch = nil
local applying = false

local function cleanBase(value)
	local base = tostring(value or ""):gsub("%s+", ""):gsub("/+$", "")
	if not base:match("^https://[%w%.%-_:]+$") then
		return nil
	end
	return base
end

local function requestJson(method, url, payload, token)
	local headers = { ["Content-Type"] = "application/json", ["Accept"] = "application/json" }
	if token then headers.Authorization = "Bearer " .. token end
	local options = { Url = url, Method = method, Headers = headers }
	if payload then options.Body = HttpService:JSONEncode(payload) end
	local response = HttpService:RequestAsync(options)
	local decodedOk, body = pcall(function()
		return HttpService:JSONDecode(response.Body or "{}")
	end)
	if not response.Success then
		local reason = decodedOk and body and body.error or ("HTTP " .. tostring(response.StatusCode))
		error(tostring(reason))
	end
	if not decodedOk or type(body) ~= "table" then error("Respons server tidak valid.") end
	return body
end

local function showStatus(text, isError)
	statusLabel.Text = text
	statusLabel.TextColor3 = isError and palette.red or palette.muted
end

local function pair()
	local base = cleanBase(serverInput.Text)
	local code = codeInput.Text:gsub("%s+", ""):gsub("-", ""):upper()
	if not base then
		showStatus("Masukkan alamat server HTTPS yang sama seperti di aplikasi.", true)
		return
	end
	if not code:match("^[A-F0-9]+$") or #code ~= 16 then
		showStatus("Kode pairing harus berisi 16 karakter heksadesimal.", true)
		return
	end
	local ok, result = pcall(function()
		return requestJson("POST", base .. "/api/bridge/plugin/claim", { pairingCode = code })
	end)
	if not ok then
		showStatus("Pairing gagal: " .. tostring(result), true)
		return
	end
	activeSessionId = result.sessionId
	activeToken = result.pluginToken
	currentBatch = nil
	preview.Text = ""
	codeInput.Text = ""
	applyButton.Active = false
	applyButton.AutoButtonColor = false
	showStatus("Terhubung. Sesi berlaku hingga " .. tostring(result.expiresAt or "kedaluwarsa") .. ".", false)
end

local function scanProjectAssets()
	local base = cleanBase(serverInput.Text)
	if not base or not activeSessionId or not activeToken then
		showStatus("Pasangkan plugin dengan aplikasi Android terlebih dahulu.", true)
		return
	end
	scanButton.Active = false
	scanButton.AutoButtonColor = false
	showStatus("Memindai Animasi + Audio di proyek Studio yang terbuka...", false)
	local assetsByKey = {}
	local assets = {}
	local function addId(value, objectName, assetTypeName, confirmed)
		local referenceText = tostring(value or "")
		if typeof(value) == "Content" then
			local okUri, uri = pcall(function() return value.Uri end)
			referenceText = okUri and type(uri) == "string" and uri or ""
		end
		for id in referenceText:gmatch("(%d+)") do
			if #id >= 7 and #id <= 20 then
				local key = assetTypeName .. ":" .. id
				if not assetsByKey[key] and #assets < 500 then
					local entry = {
						id = id,
						name = tostring(objectName or "Unknown"):sub(1, 100),
						assetTypeName = assetTypeName,
						confirmed = confirmed == true,
					}
					assetsByKey[key] = entry
					table.insert(assets, entry)
				elseif assetsByKey[key] and confirmed then
					assetsByKey[key].confirmed = true
				end
				end
			end
		end
	local function inspect(instance)
		local objectName = tostring(instance.Name or instance.ClassName or "Unknown")
		if instance:IsA("Animation") then
			local ok, value = pcall(function() return instance.AnimationId end)
			if ok then addId(value, objectName, "Animation", true) end
		elseif instance:IsA("Sound") then
			for _, property in ipairs({ "SoundId", "AudioContent" }) do
				local ok, value = pcall(function() return instance[property] end)
				if ok then addId(value, objectName .. " · " .. property, "Audio", true) end
			end
		elseif instance.ClassName == "AudioPlayer" then
			for _, property in ipairs({ "Asset", "AssetId", "AudioContent" }) do
				local ok, value = pcall(function() return instance[property] end)
				if ok then addId(value, objectName .. " · " .. property, "Audio", true) end
			end
		elseif instance:IsA("HumanoidDescription") then
			for _, property in ipairs(HUMANOID_DESCRIPTION_ANIMATION_PROPERTIES) do
				local ok, value = pcall(function() return instance[property] end)
				if ok then addId(value, objectName .. " · " .. property, "Animation", true) end
			end
			local ok, emotes = pcall(function() return instance:GetEmotes() end)
			if ok and type(emotes) == "table" then
				for _, values in pairs(emotes) do
					if type(values) == "table" then
						for _, value in pairs(values) do addId(value, objectName .. " · emote", "Animation", true) end
					end
				end
			end
		elseif instance:IsA("LuaSourceContainer") then
			local ok, source = pcall(function() return instance.Source end)
			if ok and type(source) == "string" then
				for line in source:gmatch("[^\r\n]+") do
					local lowered = line:lower()
					local explicit = lowered:find("rbxassetid://", 1, true) ~= nil
					local animationContext = lowered:find("anim", 1, true) or lowered:find("track", 1, true) or lowered:find("motion", 1, true)
					local audioContext = lowered:find("audio", 1, true) or lowered:find("sound", 1, true) or lowered:find("music", 1, true) or lowered:find("sfx", 1, true) or lowered:find("song", 1, true)
					if animationContext or (explicit and not audioContext) then
						addId(line, objectName .. " · script", "Animation", explicit)
					end
					if audioContext then
						addId(line, objectName .. " · script", "Audio", explicit)
					end
					if #assets >= 500 then break end
				end
			end
		end
	end
	local ok, failure = pcall(function()
		for _, service in ipairs(game:GetChildren()) do
			if not IGNORED_ROOTS[service.Name] then
				inspect(service)
				for _, descendant in ipairs(service:GetDescendants()) do
					inspect(descendant)
					if #assets >= 500 then break end
				end
			end
			if #assets >= 500 then break end
			task.wait()
		end
	end)
	if not ok then
		scanButton.Active = true
		scanButton.AutoButtonColor = true
		showStatus("Scan gagal: " .. tostring(failure):sub(1, 160), true)
		return
	end
	local payload = {
		kind = "both",
		placeId = game.PlaceId > 0 and tostring(game.PlaceId) or nil,
		gameId = game.GameId > 0 and tostring(game.GameId) or nil,
		scannedAt = os.time() * 1000,
		assets = assets,
	}
	local sent, result = pcall(function()
		return requestJson("POST", base .. "/api/bridge/plugin/" .. activeSessionId .. "/scan", payload, activeToken)
	end)
	scanButton.Active = true
	scanButton.AutoButtonColor = true
	if not sent then
		showStatus("Tidak dapat mengirim hasil scan: " .. tostring(result):sub(1, 150), true)
		return
	end
	local lines = {}
	for i = 1, math.min(#assets, 18) do
		local asset = assets[i]
		table.insert(lines, tostring(asset.assetTypeName) .. " · " .. tostring(asset.id) .. "  ·  " .. tostring(asset.name))
	end
	if #assets > #lines then table.insert(lines, "+ " .. tostring(#assets - #lines) .. " kandidat lainnya") end
	preview.Text = #assets == 0 and "Scan selesai. Tidak ditemukan kandidat yang dapat dibaca." or table.concat(lines, "\n")
	showStatus(string.format("%d kandidat Animasi + Audio dikirim ke Android. Place ID: %s%s", #assets, tostring(game.PlaceId), #assets == 500 and " (batas 500 tercapai)" or ""), false)
end

local function fetchMappings()
	local base = cleanBase(serverInput.Text)
	if not base or not activeSessionId or not activeToken then
		showStatus("Pasangkan plugin terlebih dahulu dan periksa alamat HTTPS.", true)
		return
	end
	local ok, result = pcall(function()
		return requestJson("GET", base .. "/api/bridge/plugin/" .. activeSessionId .. "/pending", nil, activeToken)
	end)
	if not ok then
		showStatus("Tidak dapat mengambil mapping: " .. tostring(result), true)
		return
	end
	if result.pending ~= true or type(result.mappings) ~= "table" then
		currentBatch = nil
		preview.Text = "Belum ada batch tertunda. Kirim mapping dari aplikasi Android."
		applyButton.Active = false
		applyButton.AutoButtonColor = false
		showStatus("Pairing aktif; belum ada mapping baru.", false)
		return
	end
	currentBatch = result
	local lines = {}
	for _, mapping in ipairs(result.mappings) do
		table.insert(lines, tostring(mapping.from) .. "  →  " .. tostring(mapping.to))
	end
	preview.Text = table.concat(lines, "\n")
	applyButton.Active = true
	applyButton.AutoButtonColor = true
	showStatus(tostring(result.count or #result.mappings) .. " pasangan siap ditinjau. Belum ada perubahan pada proyek.", false)
end

local function replaceExactIds(value, replacements)
	local count = 0
	local result = tostring(value or ""):gsub("%d+", function(id)
		local replacement = replacements[id]
		if replacement then
			count += 1
			return replacement
		end
		return id
	end)
	return result, count
end

local function replaceNested(value, replacements, visited)
	if type(value) == "string" then
		return replaceExactIds(value, replacements)
	elseif type(value) == "number" then
		local replacement = replacements[tostring(math.floor(value))]
		if replacement then return tonumber(replacement), 1 end
		return value, 0
	elseif typeof(value) == "Content" then
		local okUri, uri = pcall(function() return value.Uri end)
		if not okUri or type(uri) ~= "string" then return value, 0 end
		local nextUri, changed = replaceExactIds(uri, replacements)
		if changed == 0 or nextUri == uri then return value, 0 end
		local okContent, nextContent = pcall(function() return Content.fromUri(nextUri) end)
		if okContent then return nextContent, changed end
		return value, 0
	elseif type(value) ~= "table" then
		return value, 0
	end
	visited = visited or {}
	if visited[value] then return value, 0 end
	visited[value] = true
	local updated = {}
	local changed = 0
	for key, nestedValue in pairs(value) do
		local nextValue, nestedChanged = replaceNested(nestedValue, replacements, visited)
		updated[key] = nextValue
		changed += nestedChanged
	end
	visited[value] = nil
	return changed > 0 and updated or value, changed
end

local function replaceProperty(instance, property, replacements, stats)
	local okRead, value = pcall(function() return instance[property] end)
	if not okRead or value == nil then return end
	local nextValue, changed = replaceNested(value, replacements)
	if changed == 0 or nextValue == value then return end
	local okWrite = pcall(function() instance[property] = nextValue end)
	if okWrite then stats.replacements += changed else stats.failed += changed end
end

local function replaceAttributes(instance, replacements, stats)
	local okRead, attributes = pcall(function() return instance:GetAttributes() end)
	if not okRead or not attributes then return end
	for name, value in pairs(attributes) do
		local nextValue, changed = replaceNested(value, replacements)
		if changed > 0 and nextValue ~= value then
			local okWrite = pcall(function() instance:SetAttribute(name, nextValue) end)
			if okWrite then stats.replacements += changed else stats.failed += changed end
		end
	end
end

local function replaceTags(instance, replacements, stats)
	local okRead, tags = pcall(function() return game:GetService("CollectionService"):GetTags(instance) end)
	if not okRead or not tags then return end
	local collection = game:GetService("CollectionService")
	for _, tag in ipairs(tags) do
		local nextTag, changed = replaceExactIds(tag, replacements)
		if changed > 0 then
			local okWrite = pcall(function()
				collection:AddTag(instance, nextTag)
				collection:RemoveTag(instance, tag)
			end)
			if okWrite then stats.replacements += changed else stats.failed += changed end
		end
	end
end

local function replaceInstance(instance, replacements, stats)
	if instance:IsA("HumanoidDescription") then
		for _, property in ipairs(HUMANOID_DESCRIPTION_ANIMATION_PROPERTIES) do
			replaceProperty(instance, property, replacements, stats)
		end
		local okEmotes, emotes = pcall(function() return instance:GetEmotes() end)
		if okEmotes and emotes then
			local nextEmotes, changed = replaceNested(emotes, replacements)
			if changed > 0 then
				local okWrite = pcall(function() instance:SetEmotes(nextEmotes) end)
				if okWrite then stats.replacements += changed else stats.failed += changed end
			end
		end
	end
	if instance:IsA("StringValue") or instance:IsA("IntValue") or instance:IsA("NumberValue") then
		replaceProperty(instance, "Value", replacements, stats)
	end
	if instance:IsA("LuaSourceContainer") then replaceProperty(instance, "Source", replacements, stats) end
	for _, property in ipairs(KNOWN_ASSET_PROPERTIES[instance.ClassName] or {}) do
		replaceProperty(instance, property, replacements, stats)
	end
	replaceAttributes(instance, replacements, stats)
	replaceTags(instance, replacements, stats)
end

local function applyBatch()
	if applying or not currentBatch or not currentBatch.batchId then return end
	applying = true
	applyButton.Active = false
	applyButton.AutoButtonColor = false
	local replacements = {}
	local invalidMappings = 0
	local rows = type(currentBatch.mappings) == "table" and currentBatch.mappings or {}
	for _, mapping in ipairs(rows) do
		if type(mapping) ~= "table" then
			invalidMappings += 1
		else
			local from = tostring(mapping.from or "")
			local to = tostring(mapping.to or "")
			if from:match("^%d+$") and to:match("^%d+$") and #from >= 7 and #from <= 20 and #to >= 7 and #to <= 20 and from ~= to and not replacements[from] then
				replacements[from] = to
			else
				invalidMappings += 1
			end
		end
	end
	if invalidMappings > 0 or next(replacements) == nil then
		showStatus("Batch tidak valid; tidak ada perubahan diterapkan. Periksa ulang mapping lalu kirim kembali.", true)
		applying = false
		applyButton.Active = true
		applyButton.AutoButtonColor = true
		return
	end
	local count = 0
	local failed = 0
	local scanned = 0
	pcall(function() ChangeHistoryService:SetWaypoint("ISpooferMotion Bridge: Before Apply") end)
	for _, service in ipairs(game:GetChildren()) do
		if not IGNORED_ROOTS[service.Name] then
			local instances = { service }
			for _, descendant in ipairs(service:GetDescendants()) do table.insert(instances, descendant) end
			for _, instance in ipairs(instances) do
				local stats = { replacements = 0, failed = 0 }
				local okApply = pcall(function() replaceInstance(instance, replacements, stats) end)
				count += stats.replacements
				failed += stats.failed
				if not okApply then failed += 1 end
				scanned += 1
				if scanned % 500 == 0 then task.wait() end
			end
		end
	end
	pcall(function() ChangeHistoryService:SetWaypoint("ISpooferMotion Bridge: After Apply") end)
	local base = cleanBase(serverInput.Text)
	local ackOk, ackResult = pcall(function()
		return requestJson("POST", base .. "/api/bridge/plugin/" .. activeSessionId .. "/ack", { batchId = currentBatch.batchId }, activeToken)
	end)
	if ackOk then
		currentBatch = nil
		preview.Text = "Batch selesai. Ambil batch berikutnya dari aplikasi Android bila diperlukan."
		showStatus(string.format("Selesai: %d referensi diganti; %d gagal ditulis. Cek Undo History di Studio.", count, failed), false)
	else
		showStatus(string.format("Apply lokal selesai (%d berubah, %d gagal), tetapi ack server gagal: %s", count, failed, tostring(ackResult)), true)
	end
	applying = false
	applyButton.Active = currentBatch ~= nil
	applyButton.AutoButtonColor = currentBatch ~= nil
end

pairButton.Activated:Connect(pair)
fetchButton.Activated:Connect(fetchMappings)
scanButton.Activated:Connect(scanProjectAssets)
applyButton.Activated:Connect(applyBatch)
openButton.Click:Connect(function()
	widget.Enabled = not widget.Enabled
end)
