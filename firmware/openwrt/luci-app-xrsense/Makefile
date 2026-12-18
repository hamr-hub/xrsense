include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-xrsense
PKG_VERSION:=1.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT AND BSD-3-Clause-Clear
PKG_MAINTAINER:=XRSense contributors <https://github.com/hamr-hub/xrsense>
PKG_URL:=https://github.com/hamr-hub/xrsense

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-xrsense
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=XRSense WiFi sensing for XR1710G (MT7996)
  DEPENDS:=+luci-base +iw +jq +rpcd-mod-file +ucode
endef

define Package/luci-app-xrsense/description
  Router-side XRSense plugin for the Gemtek XR1710G (MediaTek MT7996AV,
  ImmortalWrt kernel 6.18.60 / aarch64): live T0 link telemetry
  (presence/motion/stations) and T1 MT7996 spectrum IQ capture in LuCI,
  with a bundled spectrum-capture kernel module and backup/rollback.
endef

define Build/Prepare
endef

define Build/Compile
endef

define Package/luci-app-xrsense/install
	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) ./files/usr/libexec/xrsense-ctl $(1)/usr/libexec/xrsense-ctl
	$(INSTALL_BIN) ./files/usr/libexec/xrsense-sense $(1)/usr/libexec/xrsense-sense
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/xrsense $(1)/etc/init.d/xrsense
	$(INSTALL_DIR) $(1)/usr/share/xrsense
	$(INSTALL_DATA) ./files/usr/share/xrsense/mt7996e.ko $(1)/usr/share/xrsense/mt7996e.ko
	$(INSTALL_DATA) ./files/usr/share/xrsense/NOTICE $(1)/usr/share/xrsense/NOTICE
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./files/usr/share/luci/menu.d/luci-app-xrsense.json $(1)/usr/share/luci/menu.d/luci-app-xrsense.json
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-xrsense.json $(1)/usr/share/rpcd/acl.d/luci-app-xrsense.json
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/xrsense.js $(1)/www/luci-static/resources/view/xrsense.js
endef

define Package/luci-app-xrsense/postinst
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -f /tmp/luci-indexcache* 2>/dev/null
	/etc/init.d/rpcd reload 2>/dev/null
	[ -x /etc/init.d/xrsense ] && {
		/etc/init.d/xrsense enable 2>/dev/null
		/etc/init.d/xrsense restart 2>/dev/null
	}
fi
exit 0
endef

$(eval $(call BuildPackage,luci-app-xrsense))
