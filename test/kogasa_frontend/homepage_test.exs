defmodule KogasaFrontend.HomepageTest do
  use ExUnit.Case, async: true

  alias KogasaFrontend.{Homepage, LegacySite}

  test "desktop and mobile pages use packaged fragments" do
    root = Application.app_dir(:kogasa_frontend, "priv/legacy_site/home/includes")
    assert LegacySite.homepage_fragments_root() == root

    for mobile <- [false, true] do
      html = Homepage.render_html(mobile?: mobile)
      assert html =~ File.read!(Path.join(root, "blog.html"))
      assert (html =~ File.read!(Path.join(root, "navBar.html"))) == not mobile
    end
  end
end
